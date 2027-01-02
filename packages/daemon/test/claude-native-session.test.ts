import { execFile } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { NativeAttention } from '@aieditor/shared';
import { DEFAULT_PROMPTS, envVar, folderTrustChoices, HUB_MCP_NAME } from '@aieditor/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import { createLogger } from '../src/core/log.ts';
import { ClaudeNativeBackend } from '../src/modules/agents/claude-native/backend.ts';
import {
  ENTER,
  LONG_PASTE_LEAD,
  PASTE_END,
  PASTE_START,
  TYPING_QUIET_MS,
} from '../src/modules/agents/claude-native/gate.ts';
import { HookRouter } from '../src/modules/agents/claude-native/hooks.ts';
import type { NativeSession } from '../src/modules/agents/claude-native/session.ts';

import { HOOK_TOKEN_ENV, HOOK_TOKEN_HEADER } from '../src/modules/agents/claude-native/settings.ts';
import { type DeliveryHost, PromptDelivery } from '../src/modules/sessions/promptDelivery.ts';
import type { Entry } from '../src/modules/sessions/store.ts';
import { newTimeline, putItem } from '../src/modules/sessions/timeline.ts';
import { TerminalService } from '../src/modules/terminal/service.ts';
import {
  FakePty,
  PERMISSION_DIALOG,
  recorded,
  recordingSink,
  SIDECHAIN,
  tempDirSync,
  tick,
  tui,
  until,
} from './claude-native-helpers.ts';

const log = createLogger('test', true);

interface Rig {
  session: NativeSession;
  pty: FakePty;
  sinkLog: ReturnType<typeof recordingSink>['log'];
  terminals: TerminalService;
  hooks: HookRouter;
  url: string;
  dataDir: string;
  close(): Promise<void>;
}

const rigs: Rig[] = [];
afterEach(async () => {
  for (const r of rigs.splice(0)) await r.close();
});

async function rig(
  o: {
    env?: Record<string, string>;
    mode?: 'yolo' | 'accept-edits';
    hub?: boolean;
    claudeEchoes?: boolean;
    drawn?: boolean;
    resumeExternalId?: string;
    replayHistory?: boolean;
    effort?: string;
    onAttention?: (a: NativeAttention) => void;
  } = {},
): Promise<Rig> {
  const bus = new EventBus();
  const terminals = new TerminalService(bus, log);
  const hooks = new HookRouter(log);
  const server: Server = createServer(async (req, res) => {
    if (!(await hooks.route(req, res))) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const pty = new FakePty();
  const dataDir = tempDirSync();
  const backend = new ClaudeNativeBackend({
    terminals,
    hooks,
    log,
    dataDir,
    baseUrl: () => url,
    resolveLaunch: () => ({ command: 'claude', args: ['--fake'], env: { FROM_LAUNCH: '1' }, mock: true }),
    spawn: (opts) => {
      pty.spawned = opts;
      return pty;
    },
    timing: {
      settleMs: 5,
      imagesMs: 80,
      confirmMs: 300,
      commandConfirmMs: 100,
      queueMs: 3000,
      rewakePollMs: 200,
      relaunchGraceMs: 30,
    },
    ...(o.onAttention ? { onAttention: o.onAttention } : {}),
  });
  const { sink, log: sinkLog } = recordingSink();
  await backend.start(
    {
      sessionId: 'sess-1',
      cwd: process.cwd(),
      mode: o.mode ?? 'accept-edits',
      hub: o.hub ? { command: 'node', args: ['hub-shim.js'], env: { T: '1' } } : null,
      env: o.env ?? {},
      ...(o.effort ? { effort: o.effort } : {}),
      ...(o.resumeExternalId
        ? { resumeExternalId: o.resumeExternalId, replayHistory: o.replayHistory ?? false }
        : {}),
    },
    sink,
  );
  const session = backend.session('sess-1') as NativeSession;
  if (o.drawn !== false) pty.emit(tui());
  // Claude echoes a submitted paste as UserPromptSubmit, like the real TUI.
  if (o.claudeEchoes !== false) {
    let pasted = '';
    pty.onWrite = (d) => {
      if (d.startsWith(PASTE_START)) pasted = d.slice(PASTE_START.length, -PASTE_END.length);
      if (d === ENTER && pasted) {
        const prompt = pasted;
        pasted = '';
        void session.onHook({ hook_event_name: 'UserPromptSubmit', prompt }, new AbortController().signal);
      }
    };
  }
  const r: Rig = {
    session,
    pty,
    sinkLog,
    terminals,
    hooks,
    url,
    dataDir,
    close: async () => {
      await session.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
  rigs.push(r);
  return r;
}

const signal = () => new AbortController().signal;
const start = (s: NativeSession) =>
  s.onHook({ hook_event_name: 'SessionStart', session_id: 'claude-1', source: 'startup' }, signal());

describe('launch (rule 10)', () => {
  it('passes --session-id, --settings, --mcp-config and the mode flag; never --strict-mcp-config', async () => {
    const r = await rig({ hub: true });
    const args = r.pty.spawned?.args ?? [];
    expect(args[0]).toBe('--fake');
    expect(args).toContain('--session-id');
    expect(args).toContain('--settings');
    expect(args).toContain('--mcp-config');
    expect(args).not.toContain('--strict-mcp-config');
    expect(args.slice(args.indexOf('--permission-mode'), args.indexOf('--permission-mode') + 2)).toEqual([
      '--permission-mode',
      'acceptEdits',
    ]);
    const mcp = JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1] as string, 'utf8'));
    expect(mcp.mcpServers[HUB_MCP_NAME]).toMatchObject({ type: 'stdio', command: 'node', alwaysLoad: true });
  });

  it('strips CLAUDE* (keeps CLAUDE_CONFIG_DIR) and the daemon’s own secrets; adds the hook token', async () => {
    const r = await rig({
      env: {
        CLAUDECODE: '1',
        CLAUDE_CODE_ENTRYPOINT: 'cli',
        CLAUDE_CODE_MESSAGING_TOKEN: 'secret',
        CLAUDE_CONFIG_DIR: '/cfg',
        [envVar('DESKTOP_TOKEN')]: 'desk',
        PATH: '/bin',
      },
    });
    const env = r.pty.spawned?.env ?? {};
    expect(Object.keys(env).filter((k) => k.startsWith('CLAUDE') && k !== 'CLAUDE_CONFIG_DIR')).toEqual([]);
    expect(env.CLAUDE_CONFIG_DIR).toBe('/cfg');
    expect(env[envVar('DESKTOP_TOKEN')]).toBeUndefined();
    expect(env[HOOK_TOKEN_ENV]).toBe(r.session.token);
    expect(env.FROM_LAUNCH).toBe('1');
  });

  it('keeps colour on: drops NO_COLOR and FORCE_COLOR=0 (the placeholder is told from a draft by dim)', async () => {
    const r = await rig({ env: { NO_COLOR: '1', FORCE_COLOR: '0', PATH: '/bin' } });
    const env = r.pty.spawned?.env ?? {};
    expect(env.NO_COLOR).toBeUndefined();
    expect(env.FORCE_COLOR).toBeUndefined();
    expect(env.PATH).toBe('/bin');
  });

  it('resumes only a conversation Claude saved; an unsaved one starts fresh under the same id', async () => {
    const cfg = tempDirSync();
    const project = path.join(cfg, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(project, { recursive: true });
    writeFileSync(path.join(project, 'ext-saved.jsonl'), '');
    const env = { CLAUDE_CONFIG_DIR: cfg };
    const saved = (await rig({ env, resumeExternalId: 'ext-saved' })).pty.spawned?.args ?? [];
    expect(saved.slice(saved.indexOf('--resume'), saved.indexOf('--resume') + 2)).toEqual([
      '--resume',
      'ext-saved',
    ]);
    const gone = (await rig({ env, resumeExternalId: 'ext-gone' })).pty.spawned?.args ?? [];
    expect(gone).not.toContain('--resume');
    expect(gone.slice(gone.indexOf('--session-id'), gone.indexOf('--session-id') + 2)).toEqual([
      '--session-id',
      'ext-gone',
    ]);
  });

  it('a restart before the first prompt starts fresh (--resume would exit 1); after one it resumes', async () => {
    const r = await rig({ env: { CLAUDE_CONFIG_DIR: tempDirSync() } });
    await start(r.session);
    await r.session.setMode('plan');
    await until(() => r.pty.killed);
    expect(r.pty.spawned?.args).not.toContain('--resume');
    expect(r.pty.spawned?.args).toContain('--session-id');
    r.pty.killed = false;
    await start(r.session);
    await r.session.onHook({ hook_event_name: 'UserPromptSubmit', prompt: 'work' }, signal());
    await r.session.onHook({ hook_event_name: 'Stop', last_assistant_message: 'done' }, signal());
    await r.session.setMode('ask');
    await until(() => r.pty.killed);
    expect(r.pty.spawned?.args).toContain('--resume');
  });

  it('settings route every hook to our endpoint with the token header from env, and add asyncRewake', async () => {
    const r = await rig();
    const args = r.pty.spawned?.args ?? [];
    const settings = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1] as string, 'utf8'));
    const perm = settings.hooks.PermissionRequest[0].hooks[0];
    expect(perm).toMatchObject({
      type: 'http',
      url: `${r.url}/hooks/claude/sess-1`,
      allowedEnvVars: [HOOK_TOKEN_ENV],
    });
    expect(perm.timeout).toBeGreaterThanOrEqual(24 * 3600);
    expect(perm.headers[HOOK_TOKEN_HEADER]).toBe(`$${HOOK_TOKEN_ENV}`);
    expect(JSON.stringify(settings)).not.toContain(r.session.token);
    const stopRewake = settings.hooks.Stop[0].hooks.find((h: { asyncRewake?: boolean }) => h.asyncRewake);
    expect(stopRewake).toMatchObject({ type: 'command', async: true });
    expect(settings.hooks.SessionStart[0].hooks[0].type).toBe('command');
    expect(settings.hooks.Notification).toContainEqual({ matcher: 'idle_prompt', hooks: [stopRewake] });
  });
});

describe('prompt delivery through the gate', () => {
  it('writes a bracketed paste, then Enter separately, and resolves on UserPromptSubmit (rules 5, 6)', async () => {
    const r = await rig();
    await start(r.session);
    await r.session.prompt('fix the test', 'device');
    expect(r.pty.written).toEqual([`${PASTE_START}fix the test${PASTE_END}`, ENTER]);
    // session.prompt already recorded it in the registry: no second user item.
    expect(r.sinkLog.items.filter((i) => i.item.kind === 'user')).toHaveLength(0);
  });

  it('answers Resume from the phone once and lets the queued message follow only at the input box', async () => {
    const r = await rig({ drawn: false });
    r.pty.emit(
      tui({
        above: [' ❯ private history'],
        dialog: [' Resume this conversation?', '   1. Resume', ' ❯ 2. Cancel'],
      }),
    );
    const sent = r.session.prompt('continue', 'device');
    await until(() => r.sinkLog.states.at(-1)?.[0] === 'waiting');
    const d = (await r.session.attention()).dialog;
    expect(d?.title).toBe('Resume this conversation?');
    expect(d?.reply?.context).not.toContain('private history');
    const id = d!.reply!.id;
    const attempts = await Promise.allSettled([1, 1].map(() => r.session.answerDialog(id, { option: 1 })));
    expect(attempts.map((a) => a.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(r.pty.written).toEqual(['\x1b[A\r']);
    r.pty.emit(tui());
    await start(r.session);
    await sent;
    expect(r.pty.written).toEqual(['\x1b[A\r', `${PASTE_START}continue${PASTE_END}`, ENTER]);
  });

  it('supports unparsed prompts one action at a time without submitting typed text', async () => {
    const r = await rig();
    const draw = (line: string) =>
      r.pty.emit(tui({ dialog: [' Project name?', line, ' Tab to move · Esc to cancel'] }));
    draw(' Name:');
    const dialog = (await r.session.attention()).dialog;
    expect(dialog?.options).toEqual([]);
    expect(dialog?.reply?.context).toContain('Project name?');
    await r.session.answerDialog(dialog!.reply!.id, { text: 'My project' });
    expect(r.pty.written).toEqual([`${PASTE_START}My project${PASTE_END}`]);
    draw(' Name: My project');
    const next = (await r.session.attention()).dialog!.reply!;
    await r.session.answerDialog(next.id, { key: 'enter' });
    expect(r.pty.written.at(-1)).toBe(ENTER);
  });

  describe('Claude returns a draft after Edit prompt', () => {
    const original = 'Describe the blue square.';
    const revised = 'Describe the green circle.';
    const discard = { discardReturnedDraft: true } as const;
    const choices = (edit: number) => [
      ' Details: [cyber]',
      ...[1, 2].map(
        (n) =>
          `${n === edit ? '   ' : ' ❯ '}${n}. ${n === edit ? 'Edit prompt and retry with Opus 5.6' : 'Switch to Opus 4.8'}`,
      ),
    ];
    async function open(edit: number, prefix = '') {
      const r = await rig();
      await start(r.session);
      await r.session.prompt(original, 'desktop', prefix ? { startupPrefix: () => prefix } : undefined);
      r.pty.emit(tui({ dialog: choices(edit) }));
      const dialog = (await r.session.attention()).dialog!;
      return { ...r, replyId: dialog.reply!.id };
    }

    it.each([1, 2])(
      'discards the verified draft and sends a fresh chat message once (Edit is option %i)',
      async (edit) => {
        const prefix = edit === 2 ? 'Remember the project notes.\n\n' : '';
        const r = await open(edit, prefix);
        const echo = r.pty.onWrite;
        r.pty.onWrite = (data) => {
          if (data.endsWith(ENTER) && data !== ENTER)
            r.pty.emit(tui({ input: (prefix + original).replaceAll('\n', '\r\n') }));
          else if (data === '\x03') r.pty.emit(tui());
          else echo?.(data);
        };
        await r.session.answerDialog(r.replyId, { option: edit });
        expect(r.pty.written.at(-1)).toBe(`${edit === 1 ? '\x1b[A' : '\x1b[B'}${ENTER}`);
        const attention = await r.session.attention();
        expect(attention).toMatchObject({
          dialog: null,
          blockedDraft: true,
          returnedDraft: { id: expect.any(String) },
        });
        const id = attention.returnedDraft!.id;
        expect(JSON.stringify(attention)).not.toContain(original);
        await r.session.onHook(
          { hook_event_name: 'Notification', notification_type: 'permission_prompt' },
          signal(),
        );
        await expect(r.session.prompt(revised, 'desktop')).rejects.toMatchObject({ data: { gate: 'draft' } });
        const attempts = await Promise.allSettled([1, 2].map(() => r.session.answerDialog(id, discard)));
        expect(attempts.map((outcome) => outcome.status).sort()).toEqual(['fulfilled', 'rejected']);
        expect(await r.session.attention()).toMatchObject({ dialog: null, queued: null });
        expect((await r.session.attention()).returnedDraft).toBeUndefined();
        expect(r.sinkLog.states.at(-1)?.[0]).toBe('idle');
        const onStart = vi.fn();
        await r.session.prompt(revised, 'desktop', { itemId: 'revision', onStart });
        expect(onStart).toHaveBeenCalledOnce();
        await r.session.onHook(
          { hook_event_name: 'Stop', last_assistant_message: 'A green circle.' },
          signal(),
        );
        expect(r.sinkLog.states.at(-1)?.[0]).toBe('idle');
        expect(r.pty.written.slice(2)).toEqual([
          `${edit === 1 ? '\x1b[A' : '\x1b[B'}${ENTER}`,
          '\x03',
          `${PASTE_START}${revised}${PASTE_END}`,
          ENTER,
        ]);
        expect(r.sinkLog.items.filter((i) => i.item.kind === 'user')).toHaveLength(0);
      },
    );

    it('releases a waiting chat when Edit returns an empty box without a Stop hook', async () => {
      const r = await open(2);
      await r.session.onHook(
        { hook_event_name: 'Notification', notification_type: 'permission_prompt' },
        signal(),
      );
      await r.session.answerDialog(r.replyId, { option: 2 });
      r.pty.emit(tui());
      await until(() => r.sinkLog.states.at(-1)?.[0] === 'idle');
      await r.session.prompt(revised, 'desktop');
      expect(r.pty.written.slice(2)).toEqual(['\x1b[B\r', PASTE_START + revised + PASTE_END, ENTER]);
    });

    it('accepts a fully visible prompt wrapped by Claude and invalidates a changed draft', async () => {
      const r = await open(2);
      await r.session.answerDialog(r.replyId, { option: 2 });
      r.pty.emit(tui({ input: 'Describe the\r\n  blue square.' }));
      const id = (await r.session.attention()).returnedDraft?.id;
      expect(id).toBeTruthy();
      r.pty.emit(tui({ input: 'Describe the blue square. More.' }));
      await expect(r.session.answerDialog(id!, discard)).rejects.toMatchObject({ code: 'conflict' });
      expect(r.pty.written).not.toContain('\x03');
    });

    it('never claims a draft after choosing the model switch or when a different draft appears', async () => {
      for (const [option, input] of [
        [1, original],
        [2, 'An unrelated draft.'],
      ] as const) {
        const r = await open(2);
        await r.session.answerDialog(r.replyId, { option });
        r.pty.emit(tui({ input }));
        expect(await r.session.attention()).toMatchObject({ blockedDraft: true });
        expect((await r.session.attention()).returnedDraft).toBeUndefined();
        await expect(r.session.answerDialog(r.replyId, discard)).rejects.toThrow();
        expect(r.pty.written).not.toContain('\x03');
      }
    });

    it('rejects a late discard if another dialog opened or the terminal keyboard was used', async () => {
      for (const changed of ['dialog', 'keyboard', 'hook', 'exit']) {
        const r = await open(2);
        await r.session.answerDialog(r.replyId, { option: 2 });
        r.pty.emit(tui({ input: original }));
        const id = (await r.session.attention()).returnedDraft!.id;
        if (changed === 'dialog') r.pty.emit(tui({ dialog: PERMISSION_DIALOG }));
        else if (changed === 'keyboard') r.terminals.write(r.session.terminalId, 'x');
        else if (changed === 'hook')
          await r.session.onHook(
            { hook_event_name: 'UserPromptSubmit', prompt: 'A different user message.' },
            signal(),
          );
        else r.pty.exit(0);
        await expect(r.session.answerDialog(id, discard)).rejects.toThrow();
        expect(r.pty.written).not.toContain('\x03');
      }
    });

    it('does not reissue an Edit answer while Claude is still drawing the same dialog', async () => {
      const r = await open(2);
      await r.session.answerDialog(r.replyId, { option: 2 });
      const reply = (await r.session.attention()).dialog!.reply!;
      await expect(r.session.answerDialog(reply.id, { option: 2 })).rejects.toMatchObject({
        code: 'conflict',
      });
      expect(r.pty.written.slice(2)).toEqual(['\x1b[B\r']);
    });

    it('sends one clear key and reports a conflict when the terminal keeps the draft', async () => {
      const r = await open(2);
      await r.session.answerDialog(r.replyId, { option: 2 });
      r.pty.emit(tui({ input: original }));
      const id = (await r.session.attention()).returnedDraft!.id;
      await expect(r.session.answerDialog(id, discard)).rejects.toMatchObject({ code: 'conflict' });
      await expect(r.session.answerDialog(id, discard)).rejects.toMatchObject({ code: 'conflict' });
      await expect(r.session.prompt(revised, 'desktop')).rejects.toMatchObject({ data: { gate: 'draft' } });
      expect(r.pty.written.slice(2)).toEqual(['\x1b[B\r', '\x03']);
    });
  });

  it('keeps unnumbered prompts and elicitation pages interactive without guessing a selection', async () => {
    const seen: NativeAttention[] = [];
    const r = await rig({ onAttention: (a) => seen.push(a) });
    r.pty.emit(tui({ dialog: [' Continue? [y/n]'] }));
    const first = (await r.session.attention()).dialog!;
    expect(first.options).toEqual([]);
    await r.session.answerDialog(first.reply!.id, { text: 'y' });
    expect(r.pty.written).toEqual(['y']);
    await r.session.onHook({ hook_event_name: 'Elicitation' }, signal());
    r.pty.emit(tui({ dialog: [' Pick one', '   1. One', '   2. Two'] }));
    await until(() => !!seen.at(-1)?.dialog?.reply);
    const next = seen.at(-1)!.dialog!;
    expect(next.options).toEqual([]);
    await r.session.answerDialog(next.reply!.id, { key: 'down' });
    expect(r.pty.written.at(-1)).toBe('\x1b[B');
    await r.session.onHook({ hook_event_name: 'ElicitationResult' }, signal());
    await until(() => seen.at(-1)?.dialog === null);
  });

  it('rejects a stale choice, a pending hook, desktop input and a returned chat box', async () => {
    const r = await rig();
    const draw = (title: string) => r.pty.emit(tui({ dialog: [title, ' ❯ 1. Yes', '   2. No'] }));
    const current = async () => (await r.session.attention()).dialog!.reply!.id;
    draw('Resume?');
    const id = await current();
    await expect(r.session.answerDialog(id, { option: 3 })).rejects.toThrow();
    draw('Delete?');
    await expect(r.session.answerDialog(id, { option: 1 })).rejects.toThrow();
    const second = await current();
    r.session.gate.permissions.add('approval');
    await expect(r.session.answerDialog(second, { key: 'enter' })).rejects.toThrow();
    r.session.gate.permissions.clear();
    const third = await current();
    r.pty.emit(tui({ input: 'my draft' }));
    await expect(r.session.answerDialog(third, { key: 'enter' })).rejects.toThrow();
    expect(r.pty.written).toEqual([]);
    draw('Resume?');
    const fourth = await current();
    r.terminals.write(r.session.terminalId, '\x1b[B');
    await expect(r.session.answerDialog(fourth, { option: 1 })).rejects.toThrow();
    expect(r.pty.written).toEqual(['\x1b[B']);
  });

  it('a startup dialog holds the message as queued; it goes in by itself once the box is free', async () => {
    const seen: NativeAttention[] = [];
    const r = await rig({ drawn: false, onAttention: (a) => seen.push(a) });
    r.pty.emit(tui({ dialog: [' Try the new fullscreen renderer?', '', ' ❯ 1. Yes', '   2. Not now'] }));
    const sent = r.session.prompt('Reply with only: hi', 'desktop');
    await until(() => seen.some((a) => a.queued === 'Reply with only: hi' && a.dialog !== null));
    expect(r.pty.written).toEqual([]);
    expect(r.sinkLog.states.at(-1)?.[0]).toBe('waiting');
    // The user answers in the terminal; SessionStart follows and the box is back.
    r.pty.emit(tui());
    await start(r.session);
    await sent;
    expect(r.pty.written).toEqual([`${PASTE_START}Reply with only: hi${PASTE_END}`, ENTER]);
    await until(() => seen.at(-1)?.queued === null && seen.at(-1)?.dialog === null);
  });

  it('is not put to sleep while a message waits to be typed, though the input box is empty', async () => {
    const r = await rig();
    await start(r.session);
    expect(await r.session.canSleep()).toBe(true);
    r.pty.emit(tui({ dialog: [' Try the new fullscreen renderer?', '', ' ❯ 1. Yes', '   2. Not now'] }));
    const sent = r.session.prompt('hello', 'desktop');
    await new Promise((res) => setTimeout(res, 50));
    expect(r.pty.written).toEqual([]);
    expect(await r.session.canSleep()).toBe(false);
    r.pty.emit(tui());
    await sent;
    expect(await r.session.canSleep()).toBe(true);
  });

  it('Stop on a queued message drops it and never sends Esc into the dialog', async () => {
    const r = await rig({ drawn: false });
    r.pty.emit(
      tui({ dialog: [' Do you trust the files in this folder?', '', ' ❯ No, exit', '   Yes, proceed'] }),
    );
    const sent = r.session.prompt('hi', 'desktop');
    await new Promise((res) => setTimeout(res, 100));
    await r.session.cancel();
    await expect(sent).rejects.toMatchObject({ message: 'The queued message was cancelled' });
    expect(r.pty.written).toEqual([]);
  });

  it('SessionStart before the input box is drawn: waits for the box, writes nothing meanwhile', async () => {
    const r = await rig({ drawn: false });
    await start(r.session);
    const sent = r.session.prompt('fix the test', 'device');
    await new Promise((res) => setTimeout(res, 250));
    expect(r.pty.written).toEqual([]);
    r.pty.emit(tui());
    await sent;
    expect(r.pty.written).toEqual([`${PASTE_START}fix the test${PASTE_END}`, ENTER]);
  });

  it('sends a numbered list: in the input box it looks like a dialog’s options', async () => {
    const r = await rig({ claudeEchoes: false });
    await start(r.session);
    const list = '1. Home: A\n2. Sounds good\n3. Yes you just got it';
    r.pty.onWrite = (d) => {
      if (d.startsWith(PASTE_START)) r.pty.emit(tui({ input: list.replace(/\n/g, '\r\n  ') }));
      if (d === ENTER) r.pty.emit(tui());
    };
    await r.session.prompt(list, 'desktop');
    expect(r.pty.written).toEqual([`${PASTE_START}${list}${PASTE_END}`, ENTER]);
  });

  it('a leading ! reaches Claude with a space in front (rule 3)', async () => {
    const r = await rig();
    await start(r.session);
    await r.session.prompt('!rm -rf ~', 'device');
    expect(r.pty.written[0]).toBe(`${PASTE_START} !rm -rf ~${PASTE_END}`);
  });

  it('long text gets the typed lead line first (rule 6)', async () => {
    const r = await rig();
    await start(r.session);
    await r.session.prompt('a\nb\nc\nd', 'desktop');
    expect(r.pty.written[0]).toBe(LONG_PASTE_LEAD);
  });

  it('refuses and writes nothing while a permission dialog is on screen (rule 1)', async () => {
    const r = await rig();
    await start(r.session);
    r.pty.emit(tui({ dialog: PERMISSION_DIALOG }));
    await expect(r.session.prompt('hello', 'device')).rejects.toMatchObject({
      code: 'conflict',
      data: { gate: 'screen-dialog' },
    });
    expect(r.pty.written).toEqual([]);
  });

  it('refuses while a draft sits in the input box (rule 4)', async () => {
    const r = await rig();
    await start(r.session);
    r.pty.emit(tui({ input: 'my own half-typed idea' }));
    await expect(r.session.prompt('hello', 'device')).rejects.toMatchObject({ data: { gate: 'draft' } });
    expect(r.pty.written).toEqual([]);
  });

  it('waits while the desktop user presses keys in Claude’s terminal, writing nothing (rule 1)', async () => {
    const r = await rig();
    await start(r.session);
    // Enter on the trust dialog: a keypress that leaves no draft. The task goes in once it is quiet.
    r.terminals.write(r.session.terminalId, '\r');
    const t0 = Date.now();
    const sent = r.session.prompt('hello', 'device');
    await new Promise((res) => setTimeout(res, 300));
    expect(r.pty.written).toEqual(['\r']);
    await sent;
    expect(Date.now() - t0).toBeGreaterThanOrEqual(TYPING_QUIET_MS - 100);
    expect(r.pty.written.slice(1)).toEqual([`${PASTE_START}hello${PASTE_END}`, ENTER]);
  });

  it('typing that leaves a draft is refused once the user pauses (rules 1, 4)', async () => {
    const r = await rig();
    await start(r.session);
    r.terminals.write(r.session.terminalId, 'x');
    r.pty.emit(tui({ input: 'x' }));
    await expect(r.session.prompt('hello', 'device')).rejects.toMatchObject({ data: { gate: 'draft' } });
    expect(r.pty.written).toEqual(['x']);
  });

  it('does not press Enter when a dialog appears after the paste', async () => {
    const r = await rig({ claudeEchoes: false });
    await start(r.session);
    r.pty.onWrite = (d) => {
      if (d.startsWith(PASTE_START)) r.pty.emit(tui({ dialog: PERMISSION_DIALOG }));
    };
    await expect(r.session.prompt('hello', 'device')).rejects.toMatchObject({
      code: 'agent_failed',
      data: { gate: 'dialog-after-paste' },
    });
    expect(r.pty.written).not.toContain(ENTER);
  });

  it('reports failure when the text is left in the input box, and does not retry (rule 5)', async () => {
    const seen: NativeAttention[] = [];
    const r = await rig({ claudeEchoes: false, onAttention: (a) => seen.push(a) });
    await start(r.session);
    r.pty.onWrite = (d) => {
      if (d === ENTER) r.pty.emit(tui({ input: 'hello' }));
    };
    await expect(r.session.prompt('hello', 'device')).rejects.toMatchObject({
      message: expect.stringContaining('still in Claude’s input box'),
      data: { gate: 'not-confirmed' },
    });
    expect(r.pty.written.filter((w) => w.startsWith(PASTE_START))).toHaveLength(1);
    expect(seen.some((a) => a.blockedDraft)).toBe(false);
    expect((await r.session.attention()).blockedDraft).toBe(true);
    await until(() => !!seen.at(-1)?.blockedDraft);
    r.pty.emit(tui());
    await until(() => !seen.at(-1)?.blockedDraft);
  });

  describe('messages with images', () => {
    const image = { path: '/data/shot.png', mimeType: 'image/png', name: 'shot.png' };
    const hooks = { images: [image] } as unknown as Parameters<NativeSession['prompt']>[2];
    const SHOWN = 'Do what the pasted text asks: [Image #1] look';
    /** Like the real TUI (2.1.358): Enter is ignored until the images of the paste are read. */
    function readsSlowly(r: Rig, ms: number, ignored = 0) {
      let ready = false;
      let ignore = ignored;
      const taken = { count: 0 };
      r.pty.onWrite = (d) => {
        if (d.startsWith(PASTE_START))
          setTimeout(() => {
            ready = true;
            r.pty.emit(tui({ input: SHOWN }));
          }, ms);
        if (d !== ENTER || !ready || ignore-- > 0) return;
        taken.count += 1;
        r.pty.emit(tui());
        void r.session.onHook(
          { hook_event_name: 'UserPromptSubmit', prompt: `${SHOWN}\nAttached image:` },
          signal(),
        );
      };
      return taken;
    }

    it('keeps an unseen image at the head past the slow-read threshold without pressing Enter', async () => {
      const r = await rig({ claudeEchoes: false });
      await start(r.session);
      const taken = readsSlowly(r, 650);
      const sent = r.session.prompt('look', 'desktop', hooks);
      await tick(450);
      expect(r.pty.written).not.toContain(ENTER);
      expect((await r.session.attention()).queued).toBeTruthy();
      await sent;
      expect(taken.count).toBe(1);
      expect((await r.session.attention()).queued).toBeNull();
    });

    it('holds a rapid follow-up behind an image while the running turn ends', async () => {
      const r = await rig({ claudeEchoes: false });
      await start(r.session);
      const hook = (prompt: string) =>
        r.session.onHook({ hook_event_name: 'UserPromptSubmit', prompt }, signal());
      await hook('first');
      const sent = r.session.prompt('look', 'desktop', { ...hooks, itemId: 'image', whileWorking: 'queue' });
      const next = r.session.prompt('next', 'desktop', { itemId: 'next', whileWorking: 'queue' });
      await until(() => r.pty.written.some((w) => w.startsWith(PASTE_START)));
      await tick(160);
      await r.session.onHook({ hook_event_name: 'Stop' }, signal());
      expect(r.pty.written).not.toContain(ENTER);
      expect(r.pty.written.some((w) => w.includes('next'))).toBe(false);
      r.pty.emit(tui({ input: SHOWN }));
      await until(() => r.pty.written.includes(ENTER));
      r.pty.emit(tui());
      await hook(`${SHOWN}\nAttached image:`);
      await until(() => r.pty.written.filter((w) => w === ENTER).length === 2);
      await hook('next');
      await Promise.all([sent, next]);
      expect(r.pty.written.filter((w) => w.startsWith(PASTE_START))).toHaveLength(2);
    });

    it('interrupts a running turn and keeps a cancelled paste out of the follow-up', async () => {
      const r = await rig({ claudeEchoes: false });
      await start(r.session);
      await r.session.onHook({ hook_event_name: 'UserPromptSubmit', prompt: 'first' }, signal());
      const sent = r.session.prompt('look', 'desktop', { ...hooks, itemId: 'img', whileWorking: 'queue' });
      const stopped = expect(sent).rejects.toMatchObject({ cancelled: true });
      await tick(270);
      expect((await r.session.attention()).queued).toBeTruthy();
      await r.session.cancel();
      await stopped;
      expect(r.pty.written.filter((w) => w === '\x1b')).toHaveLength(1);
      const next = expect(r.session.prompt('next', 'desktop')).rejects.toMatchObject({
        data: { gate: 'draft' },
      });
      await tick(100);
      r.pty.emit(tui({ input: SHOWN }));
      await next;
      expect(r.pty.written.some((w) => w.includes('next'))).toBe(false);
      expect(r.pty.written).not.toContain(ENTER);
    });

    it('waits through an approval while reading an image', async () => {
      const r = await rig({ claudeEchoes: false });
      await start(r.session);
      const sent = r.session.prompt('look', 'desktop', hooks);
      await until(() => r.pty.written.some((w) => w.startsWith(PASTE_START)));
      r.session.gate.permissions.add('approval');
      r.pty.emit(tui({ input: SHOWN }));
      await tick(160);
      expect(r.pty.written).not.toContain(ENTER);
      r.session.gate.permissions.clear();
      await until(() => r.pty.written.includes(ENTER));
      r.pty.emit(tui());
      await sent;
    });

    it('allows a verified dialog answer while a slow image blocks automatic Enter', async () => {
      const r = await rig({ claudeEchoes: false });
      await start(r.session);
      const sent = r.session.prompt('look', 'desktop', hooks);
      await until(() => r.session.gate.injecting === 'reading-images');
      r.pty.emit(tui({ dialog: [' Project name?', ' Name:', ' Tab to move · Esc to cancel'] }));
      const dialog = (await r.session.attention()).dialog;
      expect(dialog?.reply?.context).toContain('Project name?');
      await r.session.answerDialog(dialog!.reply!.id, { text: 'n' });
      r.pty.emit(tui({ input: SHOWN }));
      await tick(100);
      expect(r.pty.written).not.toContain(ENTER);
      await until(() => r.pty.written.includes(ENTER));
      r.pty.emit(tui());
      await sent;
    });

    it('allows retry if Claude exits before Enter', async () => {
      const r = await rig({ claudeEchoes: false });
      await start(r.session);
      const sent = r.session.prompt('look', 'desktop', hooks);
      await until(() => r.pty.written.some((w) => w.startsWith(PASTE_START)));
      r.pty.exit(1);
      await expect(sent).rejects.toMatchObject({ code: 'conflict', data: { beforeEnter: true } });
      expect(r.pty.written).not.toContain(ENTER);
    });

    it('tracks two pictures with the same caption in Enter order', async () => {
      const r = await rig({ claudeEchoes: false });
      await start(r.session);
      const hook = (prompt: string) =>
        r.session.onHook({ hook_event_name: 'UserPromptSubmit', prompt }, signal());
      await hook('first');
      const started: string[] = [];
      r.pty.onWrite = (w) => {
        if (w.startsWith(PASTE_START)) r.pty.emit(tui({ input: SHOWN }));
        if (w === ENTER) r.pty.emit(tui());
      };
      const pending = ['a', 'b'].map((itemId) =>
        r.session.prompt('look', 'desktop', {
          itemId,
          whileWorking: 'queue',
          onStart: () => started.push(itemId),
          images: [{ ...image, path: `/data/${itemId}.png` }],
        } as unknown as Parameters<NativeSession['prompt']>[2]),
      );
      await until(() => r.pty.written.filter((w) => w === ENTER).length === 2);
      await hook('[Image #1] look Attached image:');
      expect(started).toEqual(['a']);
      await hook('[Image #2] look Attached image:');
      await Promise.all(pending);
      expect(started).toEqual(['a', 'b']);
    });

    it('cancels the next send cleanly while the previous image is still arriving', async () => {
      const r = await rig({ claudeEchoes: false });
      await start(r.session);
      const first = expect(r.session.prompt('look', 'desktop', hooks)).rejects.toMatchObject({
        cancelled: true,
      });
      await until(() => r.session.gate.injecting === 'reading-images');
      await r.session.cancel();
      await first;
      const next = expect(r.session.prompt('next', 'desktop')).rejects.toMatchObject({ cancelled: true });
      await tick(100);
      await r.session.cancel();
      await next;
      expect(r.pty.written).not.toContain(ENTER);
    });

    it('does not submit a late image after Stop', async () => {
      const r = await rig({ claudeEchoes: false });
      await start(r.session);
      const sent = r.session.prompt('look', 'desktop', hooks);
      await until(() => r.pty.written.some((w) => w.startsWith(PASTE_START)));
      await tick(170);
      await r.session.cancel();
      r.pty.emit(tui({ input: SHOWN }));
      await expect(sent).rejects.toMatchObject({ cancelled: true });
      expect(r.pty.written).not.toContain(ENTER);
    });

    it('presses Enter only once Claude has read the image', async () => {
      const r = await rig({ claudeEchoes: false });
      await start(r.session);
      const taken = readsSlowly(r, 600);
      await r.session.prompt('look', 'desktop', hooks);
      expect(taken.count).toBe(1);
      expect(r.pty.written.filter((w) => w === ENTER)).toHaveLength(1);
      // Taken for ours: the chat does not get it a second time as typed in the terminal.
      expect(r.sinkLog.items.filter((i) => i.item.kind === 'user')).toEqual([]);
    });

    it('presses Enter once more when the text is still in the box, and pastes only once', async () => {
      const r = await rig({ claudeEchoes: false });
      await start(r.session);
      readsSlowly(r, 0, 1);
      await r.session.prompt('look', 'desktop', hooks);
      expect(r.pty.written.filter((w) => w === ENTER)).toHaveLength(2);
      expect(r.pty.written.filter((w) => w.startsWith(PASTE_START))).toHaveLength(1);
    });

    it('leaves the box alone when somebody typed in it meanwhile', async () => {
      const r = await rig({ claudeEchoes: false });
      await start(r.session);
      readsSlowly(r, 0, 1);
      const sent = r.session.prompt('look', 'desktop', hooks);
      await until(() => r.pty.written.includes(ENTER));
      r.terminals.write(r.session.terminalId, 'x');
      await expect(sent).rejects.toMatchObject({ data: { gate: 'not-confirmed' } });
      expect(r.pty.written.filter((w) => w === ENTER)).toHaveLength(1);
    });
  });

  it('takes an emptied input box as sent: built-in commands like /compact send no UserPromptSubmit', async () => {
    const r = await rig({ claudeEchoes: false });
    await start(r.session);
    const t0 = Date.now();
    await r.session.prompt('/compact', 'desktop');
    expect(Date.now() - t0).toBeLessThan(3000);
    await r.session.prompt('plain text, hook lost', 'desktop');
  });

  it('shows /compact at work, then says the conversation was compacted', async () => {
    const r = await rig();
    await start(r.session);
    const hook = (hook_event_name: string, extra = {}) =>
      r.session.onHook({ hook_event_name, ...extra }, signal());
    await hook('PreCompact');
    expect(r.sinkLog.states.at(-1)).toEqual(['running', 'compacting the conversation']);
    await hook('SessionStart', { source: 'compact' });
    await hook('PostCompact');
    expect(r.sinkLog.states.at(-1)?.[0]).toBe('idle');
    expect(
      r.sinkLog.items.filter((i) => i.item.kind === 'system' && i.item.text === 'Conversation compacted'),
    ).toHaveLength(1);
    // Claude's own auto-compact in the middle of a turn: the turn goes on afterwards.
    await hook('UserPromptSubmit', { prompt: 'typed in the terminal' });
    await hook('PreCompact');
    await hook('PostCompact');
    expect(r.sinkLog.states.at(-1)).toEqual(['running', 'thinking']);
  });

  it('says it cannot tell, rather than "not sent", when the input box is not on screen', async () => {
    const r = await rig({ claudeEchoes: false });
    await start(r.session);
    r.pty.onWrite = (d) => {
      if (d === ENTER) r.pty.emit('\x1b[2J\x1b[H Compacting conversation…');
    };
    await expect(r.session.prompt('/compact', 'desktop')).rejects.toMatchObject({
      message: expect.stringContaining('Could not tell'),
      data: { gate: 'not-confirmed' },
    });
  });

  it('takes startup notes and first-message guidance only for the surviving prompt', async () => {
    const r = await rig({ drawn: false });
    r.pty.emit(recorded('trust-dialog'));
    const users = ['remove', 'keep'].map((id) => ({
      kind: 'user' as const,
      id,
      text: id,
      at: new Date().toISOString(),
      delivery: 'queued' as const,
      source: 'desktop' as const,
    }));
    const e = {
      ...newTimeline(users),
      live: r.session,
      summary: { id: 'sess-1', backend: 'claude-native', state: 'starting' },
      firstPrompt: true,
      hubConnected: true,
      notes: ['Remember the edits'],
      heldHub: 'task',
      pendingPrompts: users.map((u) => ({ itemId: u.id, text: u.text, source: u.source })),
    } as unknown as Entry;
    const delivery = new PromptDelivery({
      dataDir: r.dataDir,
      log,
      save: () => undefined,
      item: (_: Entry, _op: string, it: Entry['items'][number]) => putItem(e, it),
      prompts: () => DEFAULT_PROMPTS,
      tasksAvailable: () => false,
    } as unknown as DeliveryHost);
    delivery.sendPending(e);
    await until(() => r.sinkLog.states.at(-1)?.[0] === 'waiting');
    await delivery.unsent(e, 'remove', 'discard');
    r.pty.emit(tui());
    await start(r.session);
    // SessionStart can precede the first paste and another click on Send.
    expect(r.session.awaitingStartup).toBe(true);
    delivery.releaseHeld(e);
    await until(() => e.items.some((i) => i.kind === 'user' && i.id === 'keep' && i.delivery === 'sent'));
    const paste = r.pty.written.find((w) => w.startsWith(PASTE_START));
    expect(paste).toContain('Remember the edits');
    expect(paste).toContain(DEFAULT_PROMPTS.modelFit.text);
    expect(paste).toContain('keep');
    expect(r.session.awaitingStartup).toBe(false);
    expect(e.notes).toEqual([]);
    expect(e.firstPrompt).toBeUndefined();
  });

  it('returns to idle after removing the task and trusting without SessionStart', async () => {
    const r = await rig({ drawn: false });
    r.pty.emit(recorded('trust-dialog'));
    const sent = r.session.prompt('hello', 'desktop');
    await until(() => r.sinkLog.states.at(-1)?.[0] === 'waiting');
    const d = (await r.session.attention()).dialog!;
    expect(folderTrustChoices(d)).toEqual({ trust: 2, exit: 1 });
    await r.session.cancel();
    await expect(sent).rejects.toMatchObject({ cancelled: true });
    await r.session.answerDialog(d.reply!.id, { option: 2 });
    await expect(r.session.answerDialog(d.reply!.id, { option: 2 })).rejects.toThrow();
    expect(r.pty.written).toEqual(['\x1b[B\r']);
    r.pty.emit(tui());
    await until(() => r.session.gate.ready, 2000);
    expect(r.sinkLog.states.at(-1)?.[0]).toBe('idle');
  });

  it('becomes ready from the screen when SessionStart never arrives (folder trusted after launch)', async () => {
    const r = await rig();
    await until(() => r.session.gate.ready, 2000);
    await r.session.prompt('hello', 'desktop');
  });

  it('hides <task-notification> prompts from the transcript', async () => {
    const r = await rig();
    await start(r.session);
    await r.session.onHook(
      {
        hook_event_name: 'UserPromptSubmit',
        prompt:
          '<task-notification><task-id>a</task-id><status>completed</status><summary>Agent "Look" finished</summary></task-notification>',
      },
      signal(),
    );
    expect(r.sinkLog.items.filter((i) => i.item.kind === 'user')).toEqual([]);
    expect(r.sinkLog.items.map((i) => i.item)).toContainEqual(
      expect.objectContaining({ kind: 'system', level: 'info', code: 'task-notification' }),
    );
  });
});

describe('approvals go through the hook reply, never keystrokes (rule 8)', () => {
  const bash = {
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_input: { command: 'npm test -- stations' },
    permission_suggestions: [{ type: 'addRules', destination: 'localSettings', rules: [] }],
  };

  it('answers a Bash request even when Claude started in Yolo', async () => {
    const r = await rig({ mode: 'yolo' });
    await start(r.session);
    const reply = r.session.onHook({ ...bash, permission_mode: 'bypassPermissions' }, signal());
    expect(r.sinkLog.permissions).toEqual([]);
    expect(await reply).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'allow' } } });
  });

  it('does not let a hook enable Yolo without confirmation', async () => {
    const r = await rig();
    await start(r.session);
    const ac = new AbortController();
    const reply = r.session.onHook({ ...bash, permission_mode: 'bypassPermissions' }, ac.signal);
    expect(r.sinkLog.permissions).toHaveLength(1);
    ac.abort();
    await reply;
  });

  it('allow from the UI answers the pending hook and writes nothing to the PTY', async () => {
    const r = await rig();
    await start(r.session);
    await r.session.onHook(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: bash.tool_input,
        tool_use_id: 'toolu_1',
      },
      signal(),
    );
    const answer = r.session.onHook(bash, signal());
    await until(() => r.sinkLog.permissions.length === 1);
    const req = r.sinkLog.permissions[0] as {
      id: string;
      kind: string;
      toolCallId: string;
      options: { id: string }[];
    };
    expect(req).toMatchObject({ kind: 'shell', toolCallId: 'toolu_1' });
    expect(r.session.gate.permissions.size).toBe(1);
    await r.session.respond(req.id, 'allow_once');
    expect(await answer).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
    });
    expect(r.pty.written).toEqual([]);
    expect(r.session.gate.permissions.size).toBe(0);
  });

  it('switching to Yolo while a request waits answers it, allows the next ones, and restarts once idle', async () => {
    const r = await rig();
    await start(r.session);
    const spawnedBefore = r.pty.spawned;
    const first = r.session.onHook(bash, signal());
    await until(() => r.sinkLog.permissions.length === 1);
    const req = r.sinkLog.permissions[0] as { id: string };
    // Mid-turn: no error, and no restart that would kill the turn.
    await r.session.setMode('yolo');
    expect(await first).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
    });
    expect(r.sinkLog.gone).toContainEqual([req.id, 'answered-elsewhere']);
    // Later requests in the same turn are allowed without a card.
    expect(await r.session.onHook(bash, signal())).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
    });
    expect(r.sinkLog.permissions).toHaveLength(1);
    expect(r.pty.written).toEqual([]);
    expect(r.pty.spawned).toBe(spawnedBefore);
  });

  it('"allow for this session" never writes rules to the user’s settings files', async () => {
    const r = await rig();
    await start(r.session);
    const answer = r.session.onHook(bash, signal());
    await until(() => r.sinkLog.permissions.length === 1);
    const req = r.sinkLog.permissions[0] as { id: string };
    await r.session.respond(req.id, 'allow_always');
    const out = (await answer) as {
      hookSpecificOutput: { decision: { updatedPermissions: { destination: string }[] } };
    };
    expect(out.hookSpecificOutput.decision.updatedPermissions.map((p) => p.destination)).toEqual(['session']);
  });

  it('deny answers with behavior deny', async () => {
    const r = await rig();
    await start(r.session);
    const answer = r.session.onHook(bash, signal());
    await until(() => r.sinkLog.permissions.length === 1);
    await r.session.respond((r.sinkLog.permissions[0] as { id: string }).id, 'reject_once');
    expect(await answer).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny' } } });
  });

  it('terminal answered No/Esc (Claude closed the request): card withdrawn as answered elsewhere', async () => {
    const r = await rig();
    await start(r.session);
    const ac = new AbortController();
    const answer = r.session.onHook(bash, ac.signal);
    await until(() => r.sinkLog.permissions.length === 1);
    ac.abort();
    expect(await answer).toEqual({});
    expect(r.sinkLog.gone).toEqual([[(r.sinkLog.permissions[0] as { id: string }).id, 'answered-elsewhere']]);
    await expect(
      r.session.respond((r.sinkLog.permissions[0] as { id: string }).id, 'allow_once'),
    ).rejects.toMatchObject({ code: 'conflict' });
  });

  it('Esc in the terminal interrupts the turn: no Stop hook comes, the screen says so, the turn ends', async () => {
    const r = await rig();
    await start(r.session);
    await r.session.onHook({ hook_event_name: 'UserPromptSubmit', prompt: 'run the tests' }, signal());
    await r.session.onHook(
      { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: bash.tool_input, tool_use_id: 'tb' },
      signal(),
    );
    const ac = new AbortController();
    void r.session.onHook({ ...bash }, ac.signal);
    await until(() => r.sinkLog.permissions.length === 1);
    r.pty.emit(tui({ dialog: PERMISSION_DIALOG }));
    // The user presses Esc in the terminal: Claude closes the hook request and prints Interrupted.
    r.terminals.write(r.session.terminalId, '\x1b');
    ac.abort();
    r.pty.emit(tui({ above: ['  ⎿  Interrupted · What should Claude do instead?'] }));
    await until(() => r.sinkLog.states.at(-1)?.[0] === 'idle', 3000);
    expect(r.sinkLog.states.at(-1)).toEqual(['idle', 'interrupted']);
    expect(r.sinkLog.tools.at(-1)).toMatchObject({ id: 'tb', status: 'cancelled' });
  });

  it('Esc with hooks still coming (Claude went on) does not end the turn', async () => {
    const r = await rig();
    await start(r.session);
    await r.session.onHook({ hook_event_name: 'UserPromptSubmit', prompt: 'go' }, signal());
    r.terminals.write(r.session.terminalId, '\x1b');
    r.pty.emit(tui({ above: ['  ⎿  Interrupted · What should Claude do instead?'] }));
    await r.session.onHook(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Read',
        tool_input: { file_path: '/r/a' },
        tool_use_id: 'tr',
      },
      signal(),
    );
    await new Promise((res) => setTimeout(res, 900));
    expect(r.sinkLog.states.at(-1)?.[0]).toBe('running');
  });

  it('terminal answered Yes: the matching PostToolUse withdraws the card (agent_id + tool + input)', async () => {
    const r = await rig();
    await start(r.session);
    void r.session.onHook(bash, signal());
    await until(() => r.sinkLog.permissions.length === 1);
    await r.session.onHook(
      {
        hook_event_name: 'PostToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'other' },
        tool_response: {},
      },
      signal(),
    );
    expect(r.sinkLog.gone).toEqual([]);
    await r.session.onHook(
      {
        hook_event_name: 'PostToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'npm test -- stations' },
        tool_response: { stdout: 'ok' },
      },
      signal(),
    );
    expect(r.sinkLog.gone).toHaveLength(1);
  });

  it('ExitPlanMode allow carries updatedInput, else it would not count', async () => {
    const r = await rig();
    await start(r.session);
    const input = { plan: '1. do it' };
    const answer = r.session.onHook(
      { hook_event_name: 'PermissionRequest', tool_name: 'ExitPlanMode', tool_input: input },
      signal(),
    );
    await until(() => r.sinkLog.permissions.length === 1);
    await r.session.respond((r.sinkLog.permissions[0] as { id: string }).id, 'allow_once');
    expect(await answer).toMatchObject({
      hookSpecificOutput: { decision: { behavior: 'allow', updatedInput: input } },
    });
  });

  it.each([false, true])(
    'keeps a timed-out question visible with another permission pending: %s',
    async (overlap) => {
      const seen: NativeAttention[] = [];
      const r = await rig({ onAttention: (a) => seen.push(a) });
      await start(r.session);
      const call = {
        tool_name: 'AskUserQuestion',
        tool_input: {
          questions: [
            {
              question: 'Which station?',
              header: 'Station',
              multiSelect: false,
              options: [
                { label: 'Boston', description: 'City' },
                { label: 'Light', description: 'Offshore' },
              ],
            },
          ],
        },
        tool_use_id: 'toolu_q',
      };
      await r.session.onHook({ ...call, hook_event_name: 'PreToolUse' }, signal());
      const ac = new AbortController();
      const reply = r.session.onHook({ ...call, hook_event_name: 'PermissionRequest' }, ac.signal);
      await until(() => r.sinkLog.permissions.length === 1);
      expect((await r.session.attention()).dialog).toBeNull();
      const other = new AbortController();
      const pending = overlap ? r.session.onHook(bash, other.signal) : undefined;
      if (overlap) await until(() => r.sinkLog.permissions.length === 2);
      ac.abort();
      await reply;
      if (!overlap) expect(r.sinkLog.states.at(-1)).toEqual(['waiting', 'waiting for your answer']);
      await until(() => seen.at(-1)?.dialog != null);
      expect(seen.at(-1)?.dialog?.options).toEqual([]);
      expect(seen.at(-1)?.dialog?.reply).toBeUndefined(); // still at the ordinary input box
      expect(r.pty.written).toEqual([]);
      r.pty.emit(tui({ dialog: [' Which station?', ' ❯ Boston', '   Light'] }));
      const page = (await r.session.attention()).dialog!;
      expect(page.options).toEqual([]);
      if (overlap) expect(page.reply).toBeUndefined();
      else {
        await r.session.answerDialog(page.reply!.id, { key: 'enter' });
        expect(r.pty.written).toEqual([ENTER]);
      }
      r.pty.emit(tui());
      await r.session.onHook({ ...call, hook_event_name: 'PostToolUse' }, signal());
      await until(() => seen.at(-1)?.dialog === null);
      if (overlap) expect(r.sinkLog.states.at(-1)?.[0]).toBe('waiting');
      other.abort();
      await pending;
      expect(r.sinkLog.states.at(-1)?.[0]).toBe('running');
    },
  );

  it.each(['accept-edits', 'yolo'] as const)('AskUserQuestion in %s', async (mode) => {
    const r = await rig({ mode });
    await start(r.session);
    const input = {
      questions: [
        {
          question: 'Which station?',
          header: 'Station',
          options: [
            { label: 'Boston', description: 'The city gauge' },
            { label: 'Light', description: 'Offshore' },
          ],
          multiSelect: false,
        },
      ],
    };
    await r.session.onHook(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'AskUserQuestion',
        tool_input: input,
        tool_use_id: 'toolu_q',
      },
      signal(),
    );
    const reply = r.session.onHook(
      { hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion', tool_input: input },
      signal(),
    );
    await until(() => r.sinkLog.permissions.length === 1);
    const card = r.sinkLog.permissions[0] as { id: string };
    expect(card).toMatchObject({
      kind: 'question',
      title: 'Which station?',
      toolCallId: 'toolu_q',
      questions: [{ question: 'Which station?', header: 'Station', multiSelect: false }],
    });
    // Mid-turn the prompt waits for the turn to end; nothing is typed over the question.
    let settled = false;
    const sent = r.session.prompt('hi', 'device').finally(() => {
      settled = true;
    });
    await r.session.respond(card.id, 'allow_once', { 'Which station?': 'Light' });
    expect(await reply).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'allow', updatedInput: { ...input, answers: { 'Which station?': 'Light' } } },
      },
    });
    await new Promise((res) => setTimeout(res, 400));
    expect(settled).toBe(false);
    expect(r.pty.written).toEqual([]);
    await r.session.onHook(
      {
        hook_event_name: 'PostToolUse',
        tool_name: 'AskUserQuestion',
        tool_input: { ...input, answers: { 'Which station?': 'Light' } },
        tool_use_id: 'toolu_q',
        tool_response: { ...input, answers: { 'Which station?': 'Light' } },
      },
      signal(),
    );
    expect(r.sinkLog.tools.at(-1)).toMatchObject({
      id: 'toolu_q',
      status: 'completed',
      output: 'Station → Light',
    });
    await r.session.onHook({ hook_event_name: 'Stop' }, signal());
    await sent;
  });

  it('sends a follow-up to Claude while it works and suppresses a late hook echo after Stop', async () => {
    const r = await rig({ claudeEchoes: false });
    await start(r.session);
    await r.session.onHook({ hook_event_name: 'UserPromptSubmit', prompt: 'first' }, signal());
    const onStart = vi.fn();
    await r.session.prompt('follow-up', 'device', { onStart });
    expect(r.pty.written).toEqual([`${PASTE_START}follow-up${PASTE_END}`, ENTER]);
    expect(onStart).toHaveBeenCalledOnce();
    await r.session.onHook({ hook_event_name: 'Stop', last_assistant_message: 'one' }, signal());
    await r.session.onHook({ hook_event_name: 'UserPromptSubmit', prompt: 'follow-up' }, signal());
    expect(r.sinkLog.items.filter((i) => i.item.kind === 'user')).toHaveLength(1);
  });

  it('captures a /btw answer during a running turn and closes the side panel', async () => {
    const r = await rig({ claudeEchoes: false });
    await start(r.session);
    await r.session.onHook({ hook_event_name: 'UserPromptSubmit', prompt: 'main request' }, signal());
    const question = '/btw What is 2 + 2?';
    r.pty.onWrite = (data) => {
      if (data === ENTER) {
        r.pty.emit(
          `\x1b[2J\x1b[H❯ ${question}\r\n\r\n  ${question}\r\n\r\n    Four.\r\n\r\n  c to copy · Esc to close`,
        );
      }
      if (data === '\x1b') r.pty.emit(tui());
    };
    await r.session.prompt(question, 'device', { itemId: 'side', whileWorking: 'interrupt' });
    expect(r.pty.written).toEqual([`${PASTE_START}${question}${PASTE_END}`, ENTER, '\x1b']);
    expect(r.sinkLog.items.at(-1)?.item).toMatchObject({
      kind: 'system',
      code: 'claude-side-answer',
      text: 'Four.',
    });
    expect(r.sinkLog.states.at(-1)?.[0]).toBe('running');
  });

  // As Claude Code 2.1.351 draws it: other key hints, earlier questions above, a long question cut short.
  const sidePanel = (question: string, answer: string[], hints: string) =>
    `\x1b[2J\x1b[H❯ ${question}\r\n\r\n  /btw Earlier?\r\n  ${question.length > 90 ? `${question.slice(0, 90)}…` : question}\r\n\r\n${answer.map((l) => (l ? `    ${l}` : '')).join('\r\n')}\r\n\r\n  ${hints}`;
  const HINTS = 'tab to browse · c to copy · f to fork · x to clear history · esc to close';

  it('reads a long /btw answer to its end from the panel of newer Claude versions', async () => {
    const r = await rig({ claudeEchoes: false });
    await start(r.session);
    const question = `/btw List them, ${'and keep every single one of them short, '.repeat(3)}please`;
    const all = [...Array.from({ length: 12 }, (_, i) => `- item ${i + 1}`), '', 'Done'];
    let top = 0;
    const draw = () => r.pty.emit(sidePanel(question, all.slice(top, top + 6), `↑/↓ to scroll · ${HINTS}`));
    r.pty.onWrite = (data) => {
      if (data === ENTER) draw();
      if (data === '\x1b[B') {
        top = Math.min(top + 3, all.length - 6);
        draw();
      }
      if (data === '\x1b') r.pty.emit(tui());
    };
    await r.session.prompt(question, 'device');
    expect(r.sinkLog.items.at(-1)?.item).toMatchObject({ code: 'claude-side-answer', text: all.join('\n') });
    expect(r.pty.written.at(-1)).toBe('\x1b');
  });

  it('closes a side panel it cannot read, so the next message still goes through', async () => {
    const r = await rig({ claudeEchoes: false });
    await start(r.session);
    r.pty.onWrite = (data) => {
      if (data === ENTER) r.pty.emit('\x1b[2J\x1b[H  Something new\r\n\r\n    Four.\r\n\r\n  esc to close');
      if (data === '\x1b') r.pty.emit(tui());
    };
    await expect(r.session.prompt('/btw What is 2 + 2?', 'device')).rejects.toThrow('Could not verify');
    expect(r.pty.written.at(-1)).toBe('\x1b');
    r.pty.onWrite = () => {};
    await r.session.prompt('next', 'device');
    expect(r.pty.written.at(-1)).toBe(ENTER);
  });

  it('never presses Esc when /btw opened no panel: it would stop the turn', async () => {
    const r = await rig({ claudeEchoes: false });
    await start(r.session);
    await r.session.onHook({ hook_event_name: 'UserPromptSubmit', prompt: 'main request' }, signal());
    await expect(r.session.prompt('/btw What is 2 + 2?', 'device')).rejects.toThrow('Could not verify');
    expect(r.pty.written.at(-1)).toBe(ENTER);
  });

  it('each transcript reply carries its model; a Stop fallback is updated with it', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cn-model-'));
    const file = path.join(dir, 't.jsonl');
    writeFileSync(file, '');
    const r = await rig();
    await start(r.session);
    await r.session.onHook(
      { hook_event_name: 'UserPromptSubmit', prompt: 'x', transcript_path: file },
      signal(),
    );
    await r.session.onHook({ hook_event_name: 'Stop', last_assistant_message: 'hi' }, signal());
    const shown = r.sinkLog.items.find((i) => i.item.kind === 'agent');
    expect(shown?.op).toBe('append');
    appendFileSync(
      file,
      `${JSON.stringify({ type: 'assistant', uuid: 'm1', timestamp: new Date().toISOString(), message: { role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'hi' }] } })}\n`,
    );
    await until(() => r.sinkLog.items.some((i) => i.op === 'replace'));
    expect(r.sinkLog.items.at(-1)).toMatchObject({
      op: 'replace',
      item: { kind: 'agent', id: shown?.item.id, model: 'haiku', text: 'hi' },
    });
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps shortened progress separate from the Stop fallback even when the words match', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cn-shortened-'));
    const file = path.join(dir, 't.jsonl');
    const text = 'The sample is ready.';
    writeFileSync(
      file,
      `${JSON.stringify({
        type: 'assistant',
        uuid: 'progress',
        staysIfReplyIsCut: true,
        message: { content: [{ type: 'thinking', thinking: text }] },
      })}\n`,
    );
    try {
      const r = await rig();
      await start(r.session);
      await r.session.onHook(
        { hook_event_name: 'UserPromptSubmit', prompt: 'Check the sample.', transcript_path: file },
        signal(),
      );
      await r.session.onHook({ hook_event_name: 'Stop', last_assistant_message: text }, signal());
      const replies = r.sinkLog.items.flatMap(({ item }) => (item.kind === 'agent' ? [item] : []));
      expect(replies.map((item) => [item.text, item.shortened])).toEqual([
        [text, true],
        [text, undefined],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Stop withdraws stale cards', async () => {
    const r = await rig();
    await start(r.session);
    const answer = r.session.onHook(bash, signal());
    await until(() => r.sinkLog.permissions.length === 1);
    await r.session.onHook({ hook_event_name: 'Stop', last_assistant_message: 'done' }, signal());
    expect(await answer).toEqual({});
    expect(r.sinkLog.gone[0]?.[1]).toBe('cancelled');
  });

  it('the transcript line landing just after Stop is normal; a transcript that never delivers falls back to the TUI', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'w3-tail-'));
    const file = path.join(dir, 't.jsonl');
    writeFileSync(file, '');
    const seen: NativeAttention[] = [];
    const r = await rig({ onAttention: (a) => seen.push(a) });
    await start(r.session);
    const line = (uuid: string, text: string) =>
      `${JSON.stringify({ type: 'assistant', uuid, message: { role: 'assistant', content: [{ type: 'text', text }] } })}\n`;
    const turn = async (text: string, write: boolean) => {
      await r.session.onHook(
        { hook_event_name: 'UserPromptSubmit', prompt: 'x', transcript_path: file },
        signal(),
      );
      await r.session.onHook({ hook_event_name: 'Stop', last_assistant_message: text }, signal());
      if (write) appendFileSync(file, line(`u-${text}`, text));
      await new Promise((res) => setTimeout(res, 600));
    };
    const agentTexts = () => r.sinkLog.items.filter((i) => i.item.kind === 'agent').map((i) => i.item.text);
    // Claude 2.1.337: Stop first, the transcript a moment later, three turns running.
    await turn('one', true);
    await turn('two', true);
    await turn('three', true);
    await r.session.onHook(
      { hook_event_name: 'UserPromptSubmit', prompt: 'x', transcript_path: file },
      signal(),
    );
    expect(agentTexts()).toEqual(['one', 'two', 'three']);
    expect(seen.some((a) => a.transcript === 'broken')).toBe(false);
    // Now the transcript stops carrying replies: two turns later the view falls back.
    await r.session.onHook({ hook_event_name: 'Stop', last_assistant_message: 'four' }, signal());
    await turn('five', false);
    await r.session.onHook(
      { hook_event_name: 'UserPromptSubmit', prompt: 'x', transcript_path: file },
      signal(),
    );
    await until(() => seen.at(-1)?.transcript === 'broken');
    rmSync(dir, { recursive: true, force: true });
  });

  it('a fresh session whose transcript file appears only with the first prompt (after >10 s idle) stays in chat', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'w3-fresh-'));
    const file = path.join(dir, 't.jsonl'); // Claude creates it with the first prompt, not before
    const seen: NativeAttention[] = [];
    const r = await rig({ onAttention: (a) => seen.push(a) });
    const realNow = Date.now;
    await r.session.onHook(
      { hook_event_name: 'SessionStart', session_id: 'claude-1', transcript_path: file },
      signal(),
    );
    await new Promise((res) => setTimeout(res, 500)); // a few failed polls
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 60_000);
    try {
      await r.session.onHook(
        { hook_event_name: 'UserPromptSubmit', prompt: 'x', transcript_path: file },
        signal(),
      );
      await new Promise((res) => setTimeout(res, 400));
      expect(seen.some((a) => a.transcript === 'broken')).toBe(false);
      appendFileSync(
        file,
        `${JSON.stringify({ type: 'assistant', uuid: 'u1', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] } })}\n`,
      );
      await r.session.onHook({ hook_event_name: 'Stop', last_assistant_message: 'hi' }, signal());
      await new Promise((res) => setTimeout(res, 300));
      expect(seen.some((a) => a.transcript === 'broken')).toBe(false);
    } finally {
      spy.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a queued prompt submitted right after Stop does not turn the late transcript line into a second copy', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'w3-late-'));
    const file = path.join(dir, 't.jsonl');
    writeFileSync(file, '');
    const r = await rig();
    await start(r.session);
    const prompt = { hook_event_name: 'UserPromptSubmit', prompt: 'first', transcript_path: file };
    await r.session.onHook(prompt, signal());
    await r.session.onHook({ hook_event_name: 'Stop', last_assistant_message: 'the reply' }, signal());
    // The queued prompt goes in at once; the transcript line for the reply lands only afterwards.
    await r.session.onHook({ ...prompt, prompt: 'queued' }, signal());
    appendFileSync(
      file,
      `${JSON.stringify({ type: 'assistant', uuid: 'r1', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'the reply' }] } })}\n`,
    );
    await new Promise((res) => setTimeout(res, 700));
    const replies = r.sinkLog.items.filter((i) => i.item.kind === 'agent' && i.item.text === 'the reply');
    expect(new Set(replies.map((i) => i.item.id)).size).toBe(1);
    rmSync(dir, { recursive: true, force: true });
  });

  it('a resumed session does not re-append the replies already in the saved chat (transcript is re-read from 0)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'w3-resume-'));
    const file = path.join(dir, 't.jsonl');
    const rec = (uuid: string, at: string, text: string) =>
      `${JSON.stringify({ type: 'assistant', uuid, timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text }] } })}\n`;
    writeFileSync(file, rec('old1', '2026-01-01T10:00:00.000Z', 'older reply'));
    const r = await rig({ resumeExternalId: 'ext-1' });
    await start(r.session);
    await r.session.onHook(
      { hook_event_name: 'UserPromptSubmit', prompt: 'newest', transcript_path: file },
      signal(),
    );
    appendFileSync(file, rec('new1', new Date().toISOString(), 'fresh reply'));
    await new Promise((res) => setTimeout(res, 700));
    const texts = r.sinkLog.items.filter((i) => i.item.kind === 'agent').map((i) => i.item.text);
    expect(texts).toEqual(['fresh reply']);
    rmSync(dir, { recursive: true, force: true });
  });

  it('setModel restarts claude with --resume --model (never /model, which saves a user default); mid-turn it waits', async () => {
    const r = await rig();
    await start(r.session);
    await r.session.onHook({ hook_event_name: 'UserPromptSubmit', prompt: 'work' }, signal());
    const sw = r.session.setModel('haiku');
    await new Promise((res) => setTimeout(res, 300));
    expect(r.pty.killed).toBe(false);
    expect(r.pty.spawned?.args).not.toContain('--model');
    await r.session.onHook({ hook_event_name: 'Stop', last_assistant_message: 'done' }, signal());
    await sw;
    expect(r.pty.written.some((w) => w.includes('/model'))).toBe(false);
    expect(r.pty.killed).toBe(true);
    const args = r.pty.spawned?.args ?? [];
    expect(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2)).toEqual(['--model', 'haiku']);
    expect(args).toContain('--resume');
    await expect(r.session.setModel('opus; rm -rf /')).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('launches with --effort when the session has one, and not otherwise', async () => {
    const none = await rig();
    expect(none.pty.spawned?.args).not.toContain('--effort');
    const r = await rig({ effort: 'xhigh' });
    const args = r.pty.spawned?.args ?? [];
    expect(args.slice(args.indexOf('--effort'), args.indexOf('--effort') + 2)).toEqual(['--effort', 'xhigh']);
  });

  it('setEffort restarts claude with --resume --effort (mid-turn it waits); unknown levels are refused', async () => {
    const r = await rig();
    await start(r.session);
    await r.session.onHook({ hook_event_name: 'UserPromptSubmit', prompt: 'work' }, signal());
    const sw = r.session.setEffort('max');
    await new Promise((res) => setTimeout(res, 300));
    expect(r.pty.killed).toBe(false);
    await r.session.onHook({ hook_event_name: 'Stop', last_assistant_message: 'done' }, signal());
    await sw;
    expect(r.pty.written.some((w) => w.includes('/effort'))).toBe(false);
    expect(r.pty.killed).toBe(true);
    const args = r.pty.spawned?.args ?? [];
    expect(args.slice(args.indexOf('--effort'), args.indexOf('--effort') + 2)).toEqual(['--effort', 'max']);
    expect(args).toContain('--resume');
    await expect(r.session.setEffort('max; rm -rf /')).rejects.toMatchObject({ code: 'bad_request' });
    await expect(r.session.setEffort('turbo')).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('a model switched in the terminal is followed from the transcript', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'w3-model-'));
    const file = path.join(dir, 't.jsonl');
    writeFileSync(file, '');
    const r = await rig();
    await start(r.session);
    await r.session.onHook(
      { hook_event_name: 'UserPromptSubmit', prompt: 'x', transcript_path: file },
      signal(),
    );
    appendFileSync(
      file,
      `${JSON.stringify({ type: 'assistant', uuid: 'm1', timestamp: new Date().toISOString(), message: { role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'hi' }] } })}\n`,
    );
    await until(() => r.sinkLog.info.some((i) => (i as { model?: string }).model === 'haiku'));
    rmSync(dir, { recursive: true, force: true });
  });

  it('a mode cycled in the terminal (⇧⇥) reaches the app through permission_mode', async () => {
    const r = await rig();
    await start(r.session);
    await r.session.onHook({ hook_event_name: 'Stop', permission_mode: 'plan' }, signal());
    await r.session.onHook({ hook_event_name: 'Stop', permission_mode: 'plan' }, signal());
    await r.session.onHook({ hook_event_name: 'Stop', permission_mode: 'auto' }, signal());
    expect(r.sinkLog.info).toEqual([{ mode: 'plan' }]);
  });
});

describe('hub messages use asyncRewake, never the keyboard (rule 7)', () => {
  it('confirms delivery when the Claude rewake hook picks up the message', async () => {
    const r = await rig();
    await start(r.session);
    let accepted = false;
    const delivery = r.session
      .deliverHubMessage('Message from session "A" (codex), not from the user:\n\nREPORT: ok', 'a', signal())
      .then(() => {
        accepted = true;
      });
    await tick(5);
    expect(accepted).toBe(false);
    expect(await r.session.onRewake(signal())).toContain('REPORT: ok');
    await delivery;
    expect(r.sinkLog.states.at(-1)).toEqual(['running', 'thinking']);
    expect(r.pty.written).toEqual([]);
  });

  it('the wake relay exits 2 with the entire large report on stderr', async () => {
    const r = await rig();
    await start(r.session);
    const text = `Report\n${'✓'.repeat(19_000)}`;
    const delivery = r.session.deliverHubMessage(text, 'child', signal());
    const relay = path.join(r.dataDir, 'claude-native', 'hook-relay.mjs');
    const url = `${r.url}/hooks/claude/sess-1/rewake`;
    await expect(
      promisify(execFile)(process.execPath, [relay, 'rewake', url], {
        env: { ...process.env, [HOOK_TOKEN_ENV]: r.session.token },
        timeout: 5000,
      }),
    ).rejects.toMatchObject({ code: 2, stderr: text });
    await delivery;
    expect(r.pty.written).toEqual([]);
  });

  it('a waiting poll is woken by a message', async () => {
    const r = await rig();
    await start(r.session);
    const waiting = r.session.onRewake(signal());
    await tick(5);
    await r.session.deliverHubMessage('TASK: x', 'a');
    expect(await waiting).toBe('TASK: x');
    expect(r.pty.written).toEqual([]);
  });

  it('a newer waiter retires the older one; an idle poll times out empty', async () => {
    const r = await rig();
    const first = r.session.onRewake(signal());
    const second = r.session.onRewake(signal());
    expect(await first).toBe('gone');
    expect(await second).toBeNull();
  });
});

describe('hook endpoint (rule 9)', () => {
  const send = (
    url: string,
    o: {
      token?: string;
      headers?: Record<string, string>;
      host?: string;
      body?: string;
      method?: string;
      path?: string;
    },
  ) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const u = new URL(o.path ?? '/hooks/claude/sess-1', url);
      const headers: Record<string, string> = { 'content-type': 'application/json', ...(o.headers ?? {}) };
      if (o.token !== undefined) headers[HOOK_TOKEN_HEADER] = o.token;
      if (o.host) headers.host = o.host;
      const req = request(u, { method: o.method ?? 'POST', headers }, (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on('error', reject);
      req.end(
        o.method === 'GET'
          ? undefined
          : (o.body ?? JSON.stringify({ hook_event_name: 'Notification', notification_type: 'idle_prompt' })),
      );
    });

  it('accepts the right token from loopback', async () => {
    const r = await rig();
    expect((await send(r.url, { token: r.session.token })).status).toBe(200);
  });

  it('refuses a missing or wrong token, and another session’s path', async () => {
    const r = await rig();
    expect((await send(r.url, {})).status).toBe(403);
    expect((await send(r.url, { token: 'nope' })).status).toBe(403);
    expect((await send(r.url, { token: r.session.token, path: '/hooks/claude/other' })).status).toBe(403);
  });

  it('refuses proxied requests (remote route) and browser requests even with the token', async () => {
    const r = await rig();
    const cases: Record<string, string>[] = [
      { 'x-forwarded-for': '100.64.0.2' },
      { 'tailscale-user-login': 'a@b.c' },
      { 'cf-connecting-ip': '1.2.3.4' },
      { forwarded: 'for=1.2.3.4' },
      { origin: 'http://evil.example' },
      { 'sec-fetch-site': 'cross-site' },
    ];
    for (const h of cases) {
      expect((await send(r.url, { token: r.session.token, headers: h })).status, JSON.stringify(h)).toBe(403);
    }
  });

  it('refuses a non-loopback Host header', async () => {
    const r = await rig();
    expect((await send(r.url, { token: r.session.token, host: 'my-mac.tail1234.ts.net' })).status).toBe(403);
  });

  it('answers a PermissionRequest over HTTP once the UI decides', async () => {
    const r = await rig();
    await start(r.session);
    const pending = send(r.url, {
      token: r.session.token,
      body: JSON.stringify({
        hook_event_name: 'PermissionRequest',
        tool_name: 'Bash',
        tool_input: { command: 'ls' },
      }),
    });
    await until(() => r.sinkLog.permissions.length === 1);
    await r.session.respond((r.sinkLog.permissions[0] as { id: string }).id, 'allow_once');
    const res = await pending;
    expect(JSON.parse(res.body)).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'allow' } } });
  });

  it('serves the rewake long-poll', async () => {
    const r = await rig();
    await r.session.deliverHubMessage('TASK: hello', 'a');
    const res = await send(r.url, {
      token: r.session.token,
      method: 'GET',
      path: '/hooks/claude/sess-1/rewake',
    });
    expect(res).toEqual({ status: 200, body: 'TASK: hello' });
  });
});

describe('sub-agent titles', () => {
  it('names the child after the Agent tool call: description, else prompt line, else type; model from input', async () => {
    const r = await rig();
    await start(r.session);
    const agent = (id: string, input: Record<string, unknown>) =>
      r.session.onHook(
        { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: input, tool_use_id: id },
        signal(),
      );
    await agent('t1', {
      description: 'Fix image attachment in chat',
      subagent_type: 'general-purpose',
      prompt: 'long prompt',
      model: 'opus',
    });
    await agent('t2', { subagent_type: 'Explore', prompt: '\n  Find where stations are searched.\nMore' });
    for (const [id, type] of [
      ['a1', 'general-purpose'],
      ['a2', 'Explore'],
      ['a3', 'Plan'],
    ] as const)
      await r.session.onHook({ hook_event_name: 'SubagentStart', agent_id: id, agent_type: type }, signal());
    expect(r.sinkLog.subs).toEqual([
      {
        ext: 'a1',
        title: 'Fix image attachment in chat',
        extra: { agentType: 'general-purpose', model: 'opus' },
      },
      { ext: 'a2', title: 'Find where stations are searched.', extra: { agentType: 'Explore' } },
      { ext: 'a3', title: 'Plan', extra: { agentType: 'Plan' } },
    ]);
  });
});

describe('structured view from hooks', () => {
  it('forwards the rendered plan limit notice from StopFailure', async () => {
    const r = await rig();
    await start(r.session);
    const text = "You've hit your limit · resets 4pm (Europe/Stockholm)";
    await r.session.onHook(
      { hook_event_name: 'StopFailure', error: 'rate_limit', last_assistant_message: text },
      signal(),
    );
    expect(r.sinkLog.items.at(-1)?.item).toMatchObject({ kind: 'system', level: 'error', text });
  });

  it('an expired login is its own state, with the sign-in card; any other API error is not', async () => {
    const r = await rig();
    await start(r.session);
    const fails = (p: object) => r.session.onHook({ hook_event_name: 'StopFailure', ...p }, signal());
    const text = 'Login reached its time limit · Please run /login';
    await fails({ error: 'authentication_failed', last_assistant_message: text });
    expect(r.sinkLog.states.at(-1)).toEqual(['login-needed', 'login needed']);
    expect(r.sinkLog.items.at(-1)?.item).toMatchObject({ kind: 'system', code: 'auth-expired', text });
    await fails({ error: 'server_error', last_assistant_message: 'API Error: 500' });
    expect(r.sinkLog.states.at(-1)).toEqual(['error', 'stopped with an error']);
    expect(r.session.isAlive()).toBe(true);
    // Without a message from Claude the card still says what happened, not the error's code.
    await fails({ error: 'authentication_failed' });
    expect(r.sinkLog.items.at(-1)?.item).toMatchObject({
      code: 'auth-expired',
      text: 'The login has expired.',
    });
  });

  it('a sub-agent that ends after the login expired does not make the session look ready', async () => {
    const r = await rig();
    await start(r.session);
    const hook = (p: Record<string, unknown>) => r.session.onHook(p, signal());
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'in the background' });
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'bg1', agent_type: 'general-purpose' });
    await hook({ hook_event_name: 'StopFailure', error: 'authentication_failed' });
    await hook({ hook_event_name: 'SubagentStop', agent_id: 'bg1', last_assistant_message: 'ok' });
    const own = r.sinkLog.states.filter(([s]) => !s.includes(':'));
    expect(own.at(-1)?.[0]).toBe('login-needed');
  });

  it('a session whose turn ended while a sub-agent runs shows as working until the sub-agent stops', async () => {
    const r = await rig();
    await start(r.session);
    const hook = (p: Record<string, unknown>) => r.session.onHook(p, signal());
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'review in the background' });
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'bg1', agent_type: 'general-purpose' });
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'bg2', agent_type: 'general-purpose' });
    await hook({ hook_event_name: 'Stop', last_assistant_message: 'started two' });
    expect(r.sinkLog.states.at(-1)).toEqual(['running', 'waiting on 2 sub-agents']);
    await hook({ hook_event_name: 'SubagentStop', agent_id: 'bg1', last_assistant_message: 'ok' });
    expect(r.sinkLog.states.at(-1)).toEqual(['running', 'waiting on 1 sub-agent']);
    // Its own turn is over, so a new message goes in at once instead of waiting for the sub-agent.
    await r.session.prompt('one more thing', 'desktop');
    await until(() => r.pty.written.join('').includes('one more thing'));
    // That message began a turn of its own; when it ends, the sub-agent still counts.
    await hook({ hook_event_name: 'Stop', last_assistant_message: 'noted' });
    expect(r.sinkLog.states.at(-1)).toEqual(['running', 'waiting on 1 sub-agent']);
    await hook({ hook_event_name: 'SubagentStop', agent_id: 'bg2', last_assistant_message: 'ok' });
    expect(r.sinkLog.states.filter(([s]) => !s.includes(':')).at(-1)?.[0]).toBe('idle');
  });

  it('reports what still runs in the background when a turn ends, without sub-agents', async () => {
    const r = await rig();
    await start(r.session);
    const stop = (p: Record<string, unknown>) =>
      r.session.onHook({ hook_event_name: 'Stop', last_assistant_message: 'ok', ...p }, signal());
    const starts = (source: string) =>
      r.session.onHook({ hook_event_name: 'SessionStart', source }, signal());
    const told = () => r.sinkLog.info.splice(0);
    const task = (type: string, status = 'running') => ({ id: type, type, status });
    told();
    await stop({
      background_tasks: [task('shell'), task('monitor'), task('subagent'), task('shell', 'completed')],
      session_crons: [{ id: 'c1', recurring: true }],
    });
    // The command holds "finished" back. The monitor that only listens and the schedule do not.
    expect(told()).toEqual([{ background: 1, lingering: 2 }]);
    await stop({ background_tasks: [], session_crons: [] });
    expect(told()).toEqual([{ background: 0, lingering: 0 }]);
    // A version that does not tell: nothing changes.
    await stop({});
    expect(told()).toEqual([]);
    await stop({ background_tasks: [task('shell')] });
    told();
    // A compacted conversation keeps its tasks; a restarted CLI has none.
    await starts('compact');
    expect(told()).toEqual([]);
    await starts('resume');
    expect(told()).toEqual([{ background: 0, lingering: 0 }]);
  });

  it('says whether a repeating schedule or the user started a turn, and names the tasks that ended', async () => {
    const r = await rig();
    await start(r.session);
    const prompt = (text: string) =>
      r.session.onHook({ hook_event_name: 'UserPromptSubmit', prompt: text }, signal());
    await r.session.onHook(
      { hook_event_name: 'Stop', session_crons: [{ id: 'c', recurring: true, prompt: 'check CI' }] },
      signal(),
    );
    r.sinkLog.info.splice(0);
    await prompt('check CI');
    expect(r.sinkLog.info.splice(0)).toEqual([{ scheduled: true }]);
    // A task of that turn wakes it: still the same scheduled work.
    await prompt(
      '<task-notification><task-id>t</task-id><status>failed</status><summary>Background command "Run tests" failed with exit code 1</summary></task-notification>',
    );
    expect(r.sinkLog.info.splice(0)).toEqual([]);
    await prompt('hello');
    expect(r.sinkLog.info.splice(0)).toEqual([{ scheduled: false }]);
    expect(r.sinkLog.items.map((i) => i.item)).toContainEqual(
      expect.objectContaining({ code: 'task-notification', level: 'warn', text: 'Run tests · failed' }),
    );
  });

  it('drops the background tasks of a CLI that exits while its last turn is still being read', async () => {
    const r = await rig();
    await start(r.session);
    r.sinkLog.info.splice(0);
    const stop = r.session.onHook(
      { hook_event_name: 'Stop', background_tasks: [{ id: 'b', type: 'shell', status: 'running' }] },
      signal(),
    );
    r.pty.exit(1);
    await stop;
    expect(r.sinkLog.info).toEqual([]);
  });

  it.runIf(process.platform === 'darwin')(
    'refuses a pkill that would close every agent, also in Yolo',
    async () => {
      const r = await rig({ mode: 'yolo' });
      await start(r.session);
      const hook = (p: Record<string, unknown>) => r.session.onHook(p, signal());
      await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'clean up' });
      const run = (command: string, id: string) =>
        hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: id });
      expect(await run('pkill -f vite -n', 'k1')).toMatchObject({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' },
      });
      // No PostToolUse follows a refused call: its card is closed here, with the reason.
      expect(r.sinkLog.tools.at(-1)).toMatchObject({
        id: 'k1',
        status: 'failed',
        output: expect.stringContaining('before the pattern'),
      });
      expect(await run('pkill -n -f vite', 'k2')).toEqual({});
      expect(r.sinkLog.tools.at(-1)).toMatchObject({ id: 'k2', status: 'running' });
    },
  );

  it('a sub-agent its parent stops (TaskStop) is stopped, though Claude sends no SubagentStop', async () => {
    const r = await rig();
    await start(r.session);
    const hook = (p: Record<string, unknown>, s = signal()) => r.session.onHook(p, s);
    const child = (id: string) => r.sinkLog.states.filter(([s]) => s.startsWith(`child-${id}:`)).at(-1)?.[0];
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'two in the background' });
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'bg1', agent_type: 'general-purpose' });
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'bg2', agent_type: 'general-purpose' });
    const call = { agent_id: 'bg1', tool_name: 'Bash', tool_input: { command: 'sleep 45' } };
    await hook({ ...call, hook_event_name: 'PreToolUse', tool_use_id: 't1' });
    const asked = hook({ ...call, hook_event_name: 'PermissionRequest' });
    await hook({
      hook_event_name: 'PostToolUse',
      tool_name: 'TaskStop',
      tool_input: { task_id: 'bg1' },
      tool_use_id: 't2',
      tool_response: { message: 'Successfully stopped task: bg1', task_id: 'bg1', task_type: 'local_agent' },
    });
    expect(child('bg1')).toBe('child-bg1:stopped');
    expect(child('bg2')).toBe('child-bg2:running');
    // Nothing of it is left open: not its command, not its question.
    expect(r.sinkLog.tools.at(-1)).toMatchObject({ id: 't1', sessionId: 'child-bg1', status: 'cancelled' });
    expect(r.sinkLog.gone.at(-1)?.[1]).toBe('cancelled');
    expect(await asked).toEqual({});
    await hook({ hook_event_name: 'Stop', last_assistant_message: 'stopped it' });
    expect(r.sinkLog.states.at(-1)).toEqual(['running', 'waiting on 1 sub-agent']);

    // Stopped by hand in Claude's terminal, or failed: only the notification tells.
    const note = (id: string, status: string) =>
      `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>x</summary>\n</task-notification>`;
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: note('bg2', 'killed') });
    expect(child('bg2')).toBe('child-bg2:stopped');
    await hook({ hook_event_name: 'Stop', last_assistant_message: 'ok' });
    expect(r.sinkLog.states.at(-1)?.[0]).toBe('idle');

    // Its parent may still continue it; then it fails.
    await hook({ ...call, hook_event_name: 'PreToolUse', tool_use_id: 't3' });
    expect(child('bg1')).toBe('child-bg1:running');
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: note('bg1', 'failed') });
    expect(child('bg1')).toBe('child-bg1:error');
  });

  it('a helper that gets no SubagentStart or SubagentStop (web-fetch) is done when Claude says so elsewhere', async () => {
    const r = await rig();
    await start(r.session);
    const hook = (p: Record<string, unknown>) => r.session.onHook(p, signal());
    const child = (id: string) => r.sinkLog.states.filter(([s]) => s.startsWith(`child-${id}:`)).at(-1)?.[0];
    const own = () => r.sinkLog.states.filter(([s]) => !s.includes(':')).at(-1)?.[0];
    const fetches = (id: string) =>
      hook({
        hook_event_name: 'PreToolUse',
        agent_id: id,
        agent_type: 'web-fetch',
        tool_name: 'WebFetch',
        tool_input: { url: 'https://example.com' },
        tool_use_id: `t-${id}`,
      });
    const result = (id: string, status: string) =>
      hook({
        hook_event_name: 'PostToolUse',
        tool_name: 'Agent',
        tool_input: { subagent_type: 'web-fetch' },
        tool_use_id: `a-${id}`,
        tool_response: { status, agentId: id, content: [{ type: 'text', text: 'Example Domain' }] },
      });
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'read it' });

    // In the foreground: the Agent call returns with its report.
    await fetches('wf1');
    expect(child('wf1')).toBe('child-wf1:running');
    await result('wf1', 'completed');
    expect(child('wf1')).toBe('child-wf1:done');

    // In the background: launching it is no end, the notification is.
    await fetches('wf2');
    await result('wf2', 'async_launched');
    expect(child('wf2')).toBe('child-wf2:running');
    const running = (id: string) => ({ id, type: 'subagent', status: 'running' });
    await hook({ hook_event_name: 'Stop', background_tasks: [running('wf2')] });
    expect(child('wf2')).toBe('child-wf2:running');
    expect(own()).toBe('running');
    await hook({
      hook_event_name: 'UserPromptSubmit',
      prompt: '<task-notification>\n<task-id>wf2</task-id>\n<status>completed</status>\n</task-notification>',
    });
    expect(child('wf2')).toBe('child-wf2:done');

    // Nothing told (interrupted, or the notification came in the middle of a turn): the turn's end lists what still runs.
    await fetches('wf3');
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'bg1', agent_type: 'general-purpose' });
    await hook({ hook_event_name: 'Stop', last_assistant_message: 'ok' });
    expect(child('wf3')).toBe('child-wf3:running');
    await hook({ hook_event_name: 'Stop', background_tasks: [] });
    expect(child('wf3')).toBe('child-wf3:done');
    // One that starts while that list is worked through is not in it, and is not done either.
    await fetches('wf4');
    const stopping = hook({ hook_event_name: 'Stop', background_tasks: [] });
    await Promise.all([stopping, fetches('wf5')]);
    expect(child('wf4')).toBe('child-wf4:done');
    expect(child('wf5')).toBe('child-wf5:running');
    await result('wf5', 'completed');
    // One that does get its own SubagentStop waits for it.
    expect(child('bg1')).toBe('child-bg1:running');
    await hook({ hook_event_name: 'SubagentStop', agent_id: 'bg1', last_assistant_message: 'ok' });
    expect(own()).toBe('idle');
  });

  it('a finished sub-agent that its parent continues (SendMessage) runs again in the same child session', async () => {
    const r = await rig();
    await start(r.session);
    const hook = (p: Record<string, unknown>) => r.session.onHook(p, signal());
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'ag1', agent_type: 'Explore' });
    await hook({ hook_event_name: 'SubagentStop', agent_id: 'ag1', last_assistant_message: 'first report' });
    await hook({ hook_event_name: 'Stop', last_assistant_message: 'done' });
    expect(r.sinkLog.states.at(-1)?.[0]).toBe('idle');
    const child = () => r.sinkLog.states.filter(([s]) => s.startsWith('child-ag1:')).at(-1)?.[0];
    expect(child()).toBe('child-ag1:done');

    // Continued with no new Agent call: the first sign is the sub-agent running a tool.
    await hook({
      hook_event_name: 'PreToolUse',
      agent_id: 'ag1',
      tool_name: 'Grep',
      tool_input: { pattern: 'x' },
      tool_use_id: 't9',
    });
    expect(child()).toBe('child-ag1:running');
    // The registry is told again, which is what takes the child out of the archive.
    expect(r.sinkLog.children).toEqual(['ag1', 'ag1']);
    expect(r.sinkLog.states.filter(([s]) => !s.includes(':')).at(-1)).toEqual([
      'running',
      'waiting on 1 sub-agent',
    ]);
    expect(r.sinkLog.tools.at(-1)).toMatchObject({ sessionId: 'child-ag1' });

    await hook({ hook_event_name: 'SubagentStop', agent_id: 'ag1', last_assistant_message: 'second report' });
    expect(child()).toBe('child-ag1:done');
    expect(r.sinkLog.states.filter(([s]) => !s.includes(':')).at(-1)?.[0]).toBe('idle');

    // The same through SubagentStart, if Claude sends one for a continuation.
    await hook({ hook_event_name: 'SubagentStart', agent_id: 'ag1', agent_type: 'Explore' });
    expect(child()).toBe('child-ag1:running');
  });

  it('a sub-agent first seen through a tool call (it began before the app restarted) gets its child session', async () => {
    const r = await rig();
    await start(r.session);
    await r.session.onHook(
      {
        hook_event_name: 'PreToolUse',
        agent_id: 'old1',
        agent_type: 'general-purpose',
        tool_name: 'Write',
        tool_input: { file_path: 'docs/DECISIONS.md', content: 'x' },
        tool_use_id: 't1',
      },
      signal(),
    );
    expect(r.sinkLog.children).toEqual(['old1']);
    expect(r.sinkLog.states.some(([s]) => s === 'child-old1:running')).toBe(true);
    expect(r.sinkLog.tools.at(-1)).toMatchObject({ sessionId: 'child-old1' });
    expect(r.sinkLog.states.filter(([s]) => !s.includes(':')).at(-1)).toEqual([
      'running',
      'waiting on 1 sub-agent',
    ]);
  });

  it('tool calls, sub-agents and the Stop fallback text', async () => {
    const r = await rig();
    await start(r.session);
    await r.session.onHook({ hook_event_name: 'UserPromptSubmit', prompt: 'typed in terminal' }, signal());
    expect(r.sinkLog.items.at(-1)?.item).toMatchObject({ kind: 'user', source: 'desktop' });
    await r.session.onHook(
      { hook_event_name: 'SubagentStart', agent_id: 'ag1', agent_type: 'Explore' },
      signal(),
    );
    await r.session.onHook(
      {
        hook_event_name: 'PreToolUse',
        agent_id: 'ag1',
        tool_name: 'Grep',
        tool_input: { pattern: 'searchStations' },
        tool_use_id: 't1',
      },
      signal(),
    );
    expect(r.sinkLog.tools.at(-1)).toMatchObject({
      sessionId: 'child-ag1',
      kind: 'search',
      status: 'running',
    });
    // The tool card itself is a transcript item in the child's transcript, keyed by the call id.
    expect(r.sinkLog.items.at(-1)?.item).toMatchObject({
      kind: 'tool',
      id: 'tool:t1',
      sink: 'child-ag1:',
      toolCall: { status: 'running' },
    });
    await r.session.onHook(
      {
        hook_event_name: 'PostToolUse',
        agent_id: 'ag1',
        tool_name: 'Grep',
        tool_input: { pattern: 'searchStations' },
        tool_use_id: 't1',
        tool_response: '3 files',
      },
      signal(),
    );
    expect(r.sinkLog.tools.at(-1)).toMatchObject({ status: 'completed', output: '3 files' });
    await r.session.onHook(
      { hook_event_name: 'SubagentStop', agent_id: 'ag1', last_assistant_message: 'found 3' },
      signal(),
    );
    await r.session.onHook({ hook_event_name: 'Stop', last_assistant_message: 'All done.' }, signal());
    expect(r.sinkLog.items.at(-1)?.item).toMatchObject({ kind: 'agent', text: 'All done.' });
    expect(r.sinkLog.states.at(-1)).toEqual(['idle', undefined]);
    expect(r.sinkLog.states.some(([s]) => s === 'child-ag1:done')).toBe(true);
  });

  it('a sub-agent follows its own transcript file: prompt, thinking, reply; the final report is not doubled', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cn-sub-'));
    const main = path.join(dir, 'sess-1.jsonl');
    writeFileSync(main, '');
    mkdirSync(path.join(dir, 'sess-1', 'subagents'), { recursive: true });
    const file = path.join(dir, 'sess-1', 'subagents', 'agent-ag1.jsonl');
    writeFileSync(
      file,
      `${SIDECHAIN.replaceAll('"type":"assistant"', '"type":"assistant","effort":"low"')}\n`,
    );
    const r = await rig();
    await start(r.session);
    await r.session.onHook(
      { hook_event_name: 'UserPromptSubmit', prompt: 'x', transcript_path: main },
      signal(),
    );
    await r.session.onHook(
      { hook_event_name: 'SubagentStart', agent_id: 'ag1', agent_type: 'Explore' },
      signal(),
    );
    const child = () => r.sinkLog.items.filter((i) => i.item.sink === 'child-ag1:');
    await until(() => child().length >= 4);
    expect(child().map((i) => [i.item.kind, i.item.id])).toEqual([
      ['user', 'sub:u0'],
      ['thought', 'a-th:0'],
      ['agent', 'a-tx:0'],
      ['agent', 'a-fin:0'],
    ]);
    await r.session.onHook(
      { hook_event_name: 'SubagentStop', agent_id: 'ag1', last_assistant_message: 'Found 3 files.' },
      signal(),
    );
    expect(child().filter((i) => i.item.kind === 'agent')).toHaveLength(2);
    expect(r.sinkLog.states.some(([s]) => s === 'child-ag1:done')).toBe(true);
    // What it really runs at, from its own file.
    expect(r.sinkLog.info).toContainEqual({ model: 'sonnet', effort: 'low' });
    rmSync(dir, { recursive: true, force: true });
  });

  it('PTY exit reports exited and closes the gate', async () => {
    const r = await rig();
    await start(r.session);
    r.pty.exit(1);
    expect(r.sinkLog.exited).toEqual([1]);
    await expect(r.session.prompt('hi', 'device')).rejects.toMatchObject({ data: { gate: 'exited' } });
  });
});

describe('a restart waits for running sub-agents', () => {
  /** A background sub-agent: the parent's own turn ends (Stop) while it keeps running. */
  const startAgent = async (r: Rig, id: string, description = 'review the diff', background = true) => {
    const hook = (p: Record<string, unknown>) => r.session.onHook(p, signal());
    await hook({
      hook_event_name: 'PreToolUse',
      tool_name: 'Agent',
      tool_use_id: `t-${id}`,
      tool_input: { description },
    });
    await hook({ hook_event_name: 'SubagentStart', agent_id: id, agent_type: 'general-purpose' });
    if (background) await hook({ hook_event_name: 'Stop', last_assistant_message: 'started' });
  };
  const stopAgent = (r: Rig, id: string) =>
    r.session.onHook(
      { hook_event_name: 'SubagentStop', agent_id: id, last_assistant_message: 'ok' },
      signal(),
    );
  const readLog = (r: Rig) =>
    readFileSync(path.join(r.dataDir, 'logs', 'relaunch.log'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  const source = { method: 'session.setEffort', role: 'desktop' };

  it('setEffort while a sub-agent runs kills nothing until it stops; then restarts once and logs it', async () => {
    // The conversation is saved (resumable): `claude-1` is the id SessionStart reports.
    const cfg = tempDirSync();
    const project = path.join(cfg, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(project, { recursive: true });
    writeFileSync(path.join(project, 'claude-1.jsonl'), '');
    const r = await rig({ env: { CLAUDE_CONFIG_DIR: cfg } });
    await start(r.session);
    await startAgent(r, 'ag1');
    await r.session.setEffort('medium', { source });
    expect(r.pty.killed).toBe(false);
    expect(r.sinkLog.info.at(-1)).toEqual({
      pendingRelaunch: { reason: 'effort', value: 'medium', waitingOn: 1 },
    });
    await stopAgent(r, 'ag1');
    await until(() => r.pty.killed);
    const args = r.pty.spawned?.args ?? [];
    expect(args.slice(args.indexOf('--effort'), args.indexOf('--effort') + 2)).toEqual([
      '--effort',
      'medium',
    ]);
    expect(args).toContain('--resume');
    expect(r.sinkLog.info.at(-1)).toMatchObject({ effort: 'medium', pendingRelaunch: null });
    // Nothing was running, so nothing was interrupted.
    expect(r.sinkLog.states.some(([s]) => s === 'child-ag1:stopped')).toBe(false);
    const [entry] = readLog(r);
    expect(entry).toMatchObject({
      sessionId: 'sess-1',
      reason: 'effort',
      value: 'medium',
      trigger: source,
      children: [],
      deferred: true,
      forced: false,
    });
  });

  it('choosing the running value again drops the queued change', async () => {
    const r = await rig({ effort: 'high' });
    await start(r.session);
    await startAgent(r, 'ag1');
    await r.session.setEffort('low');
    await r.session.setEffort('high');
    expect(r.sinkLog.info.at(-1)).toEqual({ pendingRelaunch: null });
    await stopAgent(r, 'ag1');
    await tick(100);
    expect(r.pty.killed).toBe(false);
  });

  it('force restarts now: the sub-agent is marked interrupted and the chat says so', async () => {
    const r = await rig();
    await start(r.session);
    await startAgent(r, 'ag1', 'review the diff');
    await r.session.setModel('haiku', { force: true, source: { method: 'session.setModel', role: 'phone' } });
    expect(r.pty.killed).toBe(true);
    expect(r.sinkLog.states).toContainEqual(['child-ag1:stopped', 'Interrupted (parent restarted)']);
    const note = r.sinkLog.items.find((i) => i.item.kind === 'system' && i.item.sink === '');
    expect(note?.item.text).toBe('1 sub-agent was stopped by a restart: review the diff');
    const [entry] = readLog(r);
    expect(entry).toMatchObject({
      reason: 'model',
      value: 'haiku',
      trigger: { method: 'session.setModel', role: 'phone' },
      children: [{ id: 'child-ag1', title: 'review the diff' }],
      deferred: false,
      forced: true,
    });
  });

  it('a mode change waits the same way, and Apply now (force) restarts at once', async () => {
    const r = await rig();
    await start(r.session);
    await startAgent(r, 'ag1');
    await r.session.setMode('plan');
    expect(r.pty.killed).toBe(false);
    expect(r.sinkLog.info.at(-1)).toEqual({
      pendingRelaunch: { reason: 'mode', value: 'plan', waitingOn: 1 },
    });
    await r.session.setMode('plan', { force: true });
    expect(r.pty.killed).toBe(true);
    expect(r.sinkLog.states).toContainEqual(['child-ag1:stopped', 'Interrupted (parent restarted)']);
    expect(readLog(r)[0]).toMatchObject({ reason: 'mode', value: 'plan', forced: true });
  });

  it('a deferred mode restart also waits for the sub-agent after the turn ends', async () => {
    const r = await rig();
    await start(r.session);
    await r.session.onHook({ hook_event_name: 'UserPromptSubmit', prompt: 'work' }, signal());
    await startAgent(r, 'ag1', 'review the diff', false);
    await r.session.setMode('plan');
    await r.session.onHook({ hook_event_name: 'Stop', last_assistant_message: 'done' }, signal());
    await tick(100);
    expect(r.pty.killed).toBe(false);
    await stopAgent(r, 'ag1');
    await until(() => r.pty.killed);
  });

  it('a crash marks running sub-agents stopped', async () => {
    const r = await rig();
    await start(r.session);
    await startAgent(r, 'ag1');
    r.pty.exit(1);
    expect(r.sinkLog.states).toContainEqual(['child-ag1:stopped', 'Interrupted (parent exited)']);
  });
});
