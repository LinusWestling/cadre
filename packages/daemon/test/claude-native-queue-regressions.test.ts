// Claude native: queued effort switches are worded as effort switches, and a prompt Claude queued
// during a turn that was then interrupted (Esc / Stop) cannot swallow a later identical terminal prompt.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import { createLogger } from '../src/core/log.ts';
import { ClaudeNativeBackend } from '../src/modules/agents/claude-native/backend.ts';
import { HookRouter } from '../src/modules/agents/claude-native/hooks.ts';
import type { NativeSession } from '../src/modules/agents/claude-native/session.ts';
import { TerminalService } from '../src/modules/terminal/service.ts';
import {
  FakePty,
  PERMISSION_DIALOG,
  recordingSink,
  tempDirSync,
  tick,
  tui,
  until,
} from './claude-native-helpers.ts';

const log = createLogger('test', true);
const signal = () => new AbortController().signal;
const INTERRUPTED = '  ⎿  Interrupted · What should Claude do instead?';

interface Rig {
  session: NativeSession;
  pty: FakePty;
  sinkLog: ReturnType<typeof recordingSink>['log'];
  terminals: TerminalService;
  /** The next process cannot start. */
  spawnFails: boolean;
}

const rigs: Rig[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const r of rigs.splice(0)) await r.session.close();
});

async function rig(queueMs = 3000): Promise<Rig> {
  const terminals = new TerminalService(new EventBus(), log);
  const pty = new FakePty();
  const backend = new ClaudeNativeBackend({
    terminals,
    hooks: new HookRouter(log),
    log,
    dataDir: tempDirSync(),
    baseUrl: () => 'http://127.0.0.1:1',
    resolveLaunch: () => ({ command: 'claude', args: [], mock: true }),
    spawn: () => {
      if (rigs.some((x) => x.pty === pty && x.spawnFails)) throw new Error('no pty');
      return pty;
    },
    timing: {
      settleMs: 5,
      confirmMs: 100,
      commandConfirmMs: 20,
      queueMs,
      rewakePollMs: 200,
      relaunchGraceMs: 30,
    },
  });
  const { sink, log: sinkLog } = recordingSink();
  await backend.start(
    { sessionId: 'sess-1', cwd: process.cwd(), mode: 'accept-edits', hub: null, env: {} },
    sink,
  );
  const session = backend.session('sess-1') as NativeSession;
  pty.emit(tui());
  await session.onHook(
    { hook_event_name: 'SessionStart', session_id: 'claude-1', source: 'startup' },
    signal(),
  );
  const r: Rig = { session, pty, sinkLog, terminals, spawnFails: false };
  rigs.push(r);
  return r;
}

const submit = (r: Rig, prompt: string) =>
  r.session.onHook({ hook_event_name: 'UserPromptSubmit', prompt }, signal());

/** A turn in which Claude has begun to work: before that, Esc would put its prompt back in the input box. */
async function longTurn(r: Rig): Promise<void> {
  await submit(r, 'long turn');
  const call = { tool_name: 'Read', tool_input: {}, tool_use_id: 'begun' };
  await r.session.onHook({ ...call, hook_event_name: 'PreToolUse' }, signal());
  await r.session.onHook({ ...call, hook_event_name: 'PostToolUse' }, signal());
}

/** A turn runs ('first', typed in the terminal); the app sends 'repeat me', which Claude queues. */
async function queuedPrompt(r: Rig): Promise<void> {
  await submit(r, 'first');
  await r.session.prompt('repeat me', 'device');
  expect(r.pty.written.at(-1)).toBe('\r');
}

const userTexts = (r: Rig) => r.sinkLog.items.filter((i) => i.item.kind === 'user').map((i) => i.item.text);

it('keeps an unrelated terminal message and leaves the queued prompt waiting for its own hook', async () => {
  const r = await rig();
  await submit(r, 'first');
  const onStart = vi.fn();
  const sent = r.session.prompt('go', 'desktop', { itemId: 'go', whileWorking: 'queue', onStart });
  await until(() => r.pty.written.at(-1) === '\r');
  await submit(r, 'look at the logo');
  expect(onStart).not.toHaveBeenCalled();
  expect(userTexts(r)).toContain('look at the logo');
  await submit(r, 'go');
  await sent;
  expect(onStart).toHaveBeenCalledOnce();
  expect(userTexts(r)).not.toContain('go');
});

it('confirms collapsed queued pastes one at a time in Enter order', async () => {
  const r = await rig();
  await submit(r, 'first');
  const order: string[] = [];
  const pending = ['a', 'b'].map((itemId) =>
    r.session.prompt(itemId.repeat(850), 'desktop', {
      itemId,
      whileWorking: 'queue',
      onStart: () => order.push(itemId),
    }),
  );
  await until(() => r.pty.written.filter((w) => w === '\r').length === 2);
  await submit(r, 'Do what the pasted text asks: [Pasted text #1 +4 lines]');
  expect(order).toEqual(['a']);
  await submit(r, 'Do what the pasted text asks: [Pasted text #2 +4 lines]');
  await Promise.all(pending);
  expect(order).toEqual(['a', 'b']);
  expect(userTexts(r)).toEqual(['first']);
});

describe('Claude native queued switch wording', () => {
  it('Stop on a queued effort switch calls it an effort switch', async () => {
    const r = await rig();
    await submit(r, 'first');
    const switching = r.session.setEffort('high');
    await r.session.cancel();
    await expect(switching).rejects.toMatchObject({
      code: 'conflict',
      message: 'The queued effort switch was cancelled',
    });
  });

  it('an effort switch that waits too long says to switch the effort later', async () => {
    const r = await rig(50);
    await submit(r, 'first');
    await expect(r.session.setEffort('high')).rejects.toMatchObject({
      code: 'conflict',
      message: 'Claude is still working: switch the effort when it is done',
    });
  });
});

describe('Claude native: a prompt Claude queued, then the turn was interrupted', () => {
  it('Stop (Esc) interrupts: a later identical prompt typed in the terminal is recorded', async () => {
    const r = await rig();
    await queuedPrompt(r);
    await r.session.cancel();
    r.pty.emit(tui({ above: [INTERRUPTED] }));
    await until(() => r.sinkLog.states.at(-1)?.[1] === 'interrupted', 3000);
    await submit(r, 'repeat me');
    expect(userTexts(r)).toEqual(['first', 'repeat me']);
  });

  it('Esc in the terminal interrupts: the same', async () => {
    const r = await rig();
    await queuedPrompt(r);
    r.terminals.write(r.session.terminalId, '\x1b');
    r.pty.emit(tui({ above: [INTERRUPTED] }));
    await until(() => r.sinkLog.states.at(-1)?.[1] === 'interrupted', 3000);
    await submit(r, 'repeat me');
    expect(userTexts(r)).toEqual(['first', 'repeat me']);
  });

  it('a turn that ends normally keeps it: Claude submits the queued prompt, which is still ours', async () => {
    const r = await rig();
    await queuedPrompt(r);
    await r.session.onHook({ hook_event_name: 'Stop', last_assistant_message: 'done' }, signal());
    await submit(r, 'repeat me');
    expect(userTexts(r)).toEqual(['first']);
  });
});

describe('Claude native sends during work', () => {
  const working = () => tui({ above: [' ✻ Working… \x1b[2m(esc to interrupt)\x1b[22m'] });
  const escapes = (r: Rig) => r.pty.written.filter((write) => write === '\x1b');
  const stop = (r: Rig) => r.session.onHook({ hook_event_name: 'Stop' }, signal());

  it('interrupts once and delivers a slash prompt and the message behind it in order', async () => {
    const r = await rig();
    await longTurn(r);
    r.pty.emit(working());
    const delivered: string[] = [];
    let entered = 0;
    r.pty.onWrite = (data) => {
      if (data === '\x1b') r.pty.emit(tui({ above: [INTERRUPTED] }));
      if (data === '\r' && ++entered === 1) {
        r.pty.emit(working());
        void submit(r, '/delegate then verify');
      }
    };
    const first = r.session.prompt('/delegate then verify', 'desktop', {
      itemId: 'first',
      whileWorking: 'interrupt',
      onStart: () => delivered.push('first'),
    });
    const second = r.session.prompt('follow-up', 'device', {
      itemId: 'second',
      whileWorking: 'interrupt',
      onStart: () => delivered.push('second'),
    });
    await first;
    await until(() => entered === 2);
    expect(delivered).toEqual(['first']);
    await submit(r, 'follow-up');
    await second;
    expect(delivered).toEqual(['first', 'second']);
    expect(escapes(r)).toEqual(['\x1b']);
    expect(r.pty.written.findIndex((w) => w.includes('/delegate then verify'))).toBeLessThan(
      r.pty.written.findIndex((w) => w.includes('follow-up')),
    );
  });

  it('does not interrupt a message Claude has just taken: the next one waits behind it', async () => {
    const r = await rig();
    await submit(r, 'first');
    r.pty.emit(working());
    const typed = (text: string) => r.pty.written.some((w) => w.includes(text));
    void r.session.prompt('second', 'desktop', { itemId: 'second', whileWorking: 'interrupt' });
    await until(() => typed('second') && r.pty.written.at(-1) === '\r');
    // Send now is the user's own wish: it waits until Claude has begun to answer.
    r.session.sendNow('second');
    await tick(300);
    expect(escapes(r)).toEqual([]);
    r.pty.onWrite = (data) => {
      if (data === '\x1b') r.pty.emit(tui({ above: [INTERRUPTED] }));
    };
    await r.session.onHook(
      { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {}, tool_use_id: 't' },
      signal(),
    );
    await until(() => escapes(r).length === 1);
    // Interrupted in its queue: typed again, and taken.
    await until(
      () => r.pty.written.filter((w) => w.includes('second')).length === 2 && r.pty.written.at(-1) === '\r',
    );
    await submit(r, 'second');
  });

  it('remembers Send now pressed while the message is being typed', async () => {
    const r = await rig();
    await submit(r, 'first');
    r.pty.emit(working());
    r.pty.onWrite = (data) => {
      if (data.includes('second')) r.session.sendNow('second');
    };
    void r.session
      .prompt('second', 'desktop', { itemId: 'second', whileWorking: 'interrupt' })
      .catch(() => {});
    await until(() => r.pty.written.at(-1) === '\r');
    await tick(100);
    expect(escapes(r)).toEqual([]);
    await r.session.onHook(
      { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {}, tool_use_id: 't' },
      signal(),
    );
    await until(() => escapes(r).length === 1);
  });

  it('waits for the turn with queue mode and never sends Esc into a permission dialog', async () => {
    const r = await rig();
    await longTurn(r);
    r.pty.emit(working());
    const first = r.session.prompt('/delegate later', 'desktop', { itemId: 'first', whileWorking: 'queue' });
    const second = r.session.prompt('then verify', 'device', { itemId: 'second', whileWorking: 'queue' });
    await tick(200);
    expect(r.pty.written).toEqual([]);
    r.pty.emit(tui({ dialog: PERMISSION_DIALOG }));
    r.session.sendNow('second');
    await tick(200);
    expect(r.pty.written).toEqual([]);
    r.pty.emit(tui());
    await stop(r);
    await Promise.all([first, second]);
    expect(escapes(r)).toEqual([]);
    expect(r.pty.written.filter((w) => w === '\r')).toHaveLength(2);
  });

  it('replays a plain message from Claude’s queue when Send now interrupts', async () => {
    const r = await rig();
    await longTurn(r);
    r.pty.emit(working());
    let entered = 0;
    r.pty.onWrite = (data) => {
      if (data === '\x1b') r.pty.emit(tui({ above: [INTERRUPTED] }));
      if (data === '\r' && ++entered === 2) void submit(r, 'queued follow-up');
    };
    const first = r.session.prompt('queued follow-up', 'desktop', {
      itemId: 'first',
      whileWorking: 'queue',
    });
    await until(() => entered === 1);
    r.session.sendNow('first');
    await first;
    expect(escapes(r)).toEqual(['\x1b']);
    expect(entered).toBe(2);
    expect(userTexts(r)).toEqual(['long turn']);
  });

  it('also replays a queued message that nothing tracks', async () => {
    const r = await rig();
    await longTurn(r);
    r.pty.emit(working());
    let entered = 0;
    r.pty.onWrite = (data) => {
      if (data === '\x1b') r.pty.emit(tui({ above: [INTERRUPTED] }));
      if (data === '\r') {
        entered += 1;
        if (entered === 2) void submit(r, 'untracked note');
        if (entered === 3) void submit(r, 'now this');
      }
    };
    await r.session.prompt('untracked note', 'desktop');
    const next = r.session.prompt('now this', 'desktop', { itemId: 'x', whileWorking: 'interrupt' });
    await next;
    expect(r.pty.written.filter((w) => w.includes('untracked note'))).toHaveLength(2);
    expect(userTexts(r)).toEqual(['long turn']);
  });

  it('interrupts once the user has stopped typing in the terminal', async () => {
    vi.useFakeTimers();
    const r = await rig();
    await longTurn(r);
    r.pty.emit(working());
    r.pty.onWrite = (data) => {
      if (data === '\x1b') r.pty.emit(tui({ above: [INTERRUPTED] }));
      if (data === '\r') void submit(r, 'correction');
    };
    r.session.gate.lastKeyboardAt = Date.now();
    const sent = r.session.prompt('correction', 'desktop', { itemId: 'x', whileWorking: 'interrupt' });
    await vi.advanceTimersByTimeAsync(700);
    expect(escapes(r)).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    await sent;
    expect(escapes(r)).toEqual(['\x1b']);
  });

  it('interrupts after an older look for an interrupted turn has ended', async () => {
    const r = await rig();
    await longTurn(r);
    r.pty.emit(working());
    // Esc in the terminal that Claude did not act on: the app looks for its effect for a while.
    r.terminals.write(r.session.terminalId, '\x1b');
    r.session.gate.lastKeyboardAt = 0;
    r.pty.written.length = 0;
    r.pty.onWrite = (data) => {
      if (data === '\x1b') r.pty.emit(tui({ above: [INTERRUPTED] }));
      if (data === '\r') void submit(r, 'correction');
    };
    const sent = r.session.prompt('correction', 'desktop', { itemId: 'x', whileWorking: 'interrupt' });
    await tick(150);
    expect(escapes(r)).toEqual([]);
    await r.session.onHook(
      { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {}, tool_use_id: 't' },
      signal(),
    );
    await sent;
    expect(escapes(r)).toEqual(['\x1b']);
  });

  it('holds a prompt after an unconfirmed interrupt and sends it at natural turn end', async () => {
    vi.useFakeTimers();
    const r = await rig();
    await longTurn(r);
    r.pty.emit(working());
    const sent = r.session.prompt('/delegate', 'desktop', { itemId: 'first', whileWorking: 'interrupt' });
    await vi.advanceTimersByTimeAsync(100);
    expect(escapes(r)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3100);
    expect(r.pty.written).toEqual(['\x1b']);
    r.pty.emit(tui());
    await stop(r);
    await vi.advanceTimersByTimeAsync(500);
    await sent;
    expect(r.pty.written.at(-1)).toBe('\r');
  });

  it('sees the interruption when an older one is still on screen', async () => {
    const r = await rig();
    await longTurn(r);
    r.pty.emit(tui({ above: [INTERRUPTED, '✻ Baking… (8s · ↓ 106 tokens)'] }));
    r.pty.onWrite = (data) => {
      // The earlier line has scrolled away: there is still just one.
      if (data === '\x1b') r.pty.emit(tui({ above: [INTERRUPTED] }));
      if (data === '\r') void submit(r, 'second correction');
    };
    await r.session.prompt('second correction', 'desktop', { itemId: 'x', whileWorking: 'interrupt' });
    expect(escapes(r)).toEqual(['\x1b']);
  });

  it('preserves explicit Stop for queued prompts', async () => {
    const r = await rig();
    await longTurn(r);
    r.pty.emit(working());
    const sent = r.session.prompt('/delegate', 'desktop', { itemId: 'first', whileWorking: 'queue' });
    const result = expect(sent).rejects.toMatchObject({ cancelled: true });
    await r.session.cancel();
    await result;
    expect(r.pty.written).toEqual(['\x1b']);
  });

  it.each(['desktop', 'device'] as const)(
    'hands %s follow-ups to Claude during auto-compaction',
    async (from) => {
      const r = await rig();
      await submit(r, 'long turn');
      await r.session.onHook({ hook_event_name: 'PreCompact' }, signal());
      r.pty.emit(tui({ above: ['✻ Compacting conversation…'] }));
      let delivered = 0;
      const sent = r.session.prompt('change course', from, {
        itemId: 'message',
        whileWorking: 'interrupt',
        onStart: () => delivered++,
      });
      await until(() => r.pty.written.includes('\r'), 1000);
      expect(escapes(r)).toEqual([]);
      expect(delivered).toBe(0);
      await r.session.onHook({ hook_event_name: 'PostCompact' }, signal());
      await submit(r, 'change course');
      await sent;
      expect(delivered).toBe(1);
      expect(r.pty.written.filter((w) => w.includes('change course'))).toHaveLength(1);
      expect(userTexts(r)).toEqual(['long turn']);
    },
  );

  it('keeps the interrupt through a blocked input and the final compaction redraw', async () => {
    const r = await rig();
    await longTurn(r);
    await r.session.onHook({ hook_event_name: 'PreCompact' }, signal());
    r.pty.emit(tui({ input: 'unfinished draft' }));
    const sent = r.session.prompt('change course', 'desktop', {
      itemId: 'message',
      whileWorking: 'interrupt',
    });
    await tick(200);
    expect(r.pty.written).toEqual([]);
    r.pty.emit(tui({ above: ['✻ Compacting conversation…'] }));
    await r.session.onHook({ hook_event_name: 'PostCompact' }, signal());
    await tick(200);
    expect(r.pty.written).toEqual([]);
    r.pty.onWrite = (data) => {
      if (data === '\x1b') r.pty.emit(tui({ above: [INTERRUPTED] }));
      if (data === '\r') void submit(r, 'change course');
    };
    r.pty.emit(working());
    await sent;
    expect(escapes(r)).toEqual(['\x1b']);
  });

  it('honors wait mode during compaction until Send now advances the message', async () => {
    const r = await rig();
    await longTurn(r);
    await r.session.onHook({ hook_event_name: 'PreCompact' }, signal());
    r.pty.emit(tui({ above: ['✻ Compacting conversation…'] }));
    const sent = r.session.prompt('change course', 'device', { itemId: 'message', whileWorking: 'queue' });
    await tick(200);
    expect(r.pty.written).toEqual([]);
    r.session.sendNow('message');
    await until(() => r.pty.written.includes('\r'), 1000);
    await r.session.onHook({ hook_event_name: 'PostCompact' }, signal());
    await submit(r, 'change course');
    await sent;
    expect(escapes(r)).toEqual([]);
  });

  it('leaves compacting and an idle screen alone', async () => {
    const r = await rig();
    await longTurn(r);
    r.pty.emit(working());
    await r.session.onHook({ hook_event_name: 'PreCompact' }, signal());
    const sent = r.session.prompt('/delegate', 'desktop', { itemId: 'first', whileWorking: 'interrupt' });
    await tick(200);
    expect(r.pty.written).toEqual([]);
    r.pty.emit(tui());
    await r.session.onHook({ hook_event_name: 'PostCompact' }, signal());
    r.session.sendNow('first');
    await tick(200);
    expect(r.pty.written).toEqual([]);
    await stop(r);
    await sent;
    expect(escapes(r)).toEqual([]);
  });
});

describe('Claude native restart', () => {
  it('a message in Claude’s queue goes into the process that a mode switch starts', async () => {
    const r = await rig();
    await submit(r, 'first');
    const sent = r.session.prompt('second', 'desktop', { itemId: 'second', whileWorking: 'interrupt' });
    await until(() => r.pty.written.at(-1) === '\r');
    await tick(150); // confirmed as queued: nothing is being typed any more
    await r.session.setMode('plan');
    const before = r.pty.written.length;
    await r.session.onHook({ hook_event_name: 'Stop' }, signal());
    await until(() => r.pty.killed);
    r.pty.emit(tui());
    await r.session.onHook({ hook_event_name: 'SessionStart', source: 'resume' }, signal());
    await until(
      () => r.pty.written.slice(before).some((w) => w.includes('second')) && r.pty.written.at(-1) === '\r',
    );
    await submit(r, 'second');
    await sent;
  });

  it('does not type a phone’s queued message into the new process once the phone lost its access', async () => {
    const r = await rig();
    await submit(r, 'first');
    let access: false | 'full' = 'full';
    const sent = r.session.prompt('from the phone', 'device', {
      itemId: 'phone',
      whileWorking: 'queue',
      canDeliver: () => access,
    });
    await until(() => r.pty.written.at(-1) === '\r');
    await tick(150);
    access = false;
    await r.session.setMode('plan');
    const before = r.pty.written.length;
    const refused = expect(sent).rejects.toMatchObject({ cancelled: true });
    await r.session.onHook({ hook_event_name: 'Stop' }, signal());
    await until(() => r.pty.killed);
    r.pty.emit(tui());
    await r.session.onHook({ hook_event_name: 'SessionStart', source: 'resume' }, signal());
    await refused;
    await tick(100);
    expect(r.pty.written.slice(before)).toEqual([]);
  });

  it('a message in Claude’s queue fails visibly when the new process cannot start', async () => {
    const r = await rig();
    await submit(r, 'first');
    const sent = r.session.prompt('second', 'desktop', { itemId: 'second', whileWorking: 'queue' });
    const refused = expect(sent).rejects.toThrow('no pty');
    await until(() => r.pty.written.at(-1) === '\r');
    await tick(150);
    r.spawnFails = true;
    const switched = expect(r.session.setModel('haiku')).rejects.toThrow('no pty');
    await r.session.onHook({ hook_event_name: 'Stop' }, signal());
    await switched;
    await refused;
  });

  it('a late SessionEnd from the replaced process does not hold messages for ever', async () => {
    const r = await rig();
    // Let the startup screen watcher see SessionStart's readiness and end.
    await new Promise((resolve) => setTimeout(resolve, 300));
    await r.session.onHook({ hook_event_name: 'SessionEnd', reason: 'other' }, signal());
    await r.session.prompt('commit and push', 'desktop');
    expect(r.pty.written.at(-1)).toBe('\r');
  });
});
