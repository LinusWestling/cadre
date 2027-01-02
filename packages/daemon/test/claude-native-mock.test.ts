// W3 against W0's fake Claude TUI (`mock-agent claude-tui`) in a real PTY: the whole native path
// (launch, hook route, gate, transcript, approvals) end to end. The TUI logs every unsafe input it
// sees (paste approving a dialog, `!`/`/` from a paste, draft + paste merges, cut keystrokes) to
// MOCK_LOG; the daemon must never produce one.
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ApprovalMode, ChatItem, PermissionRequest, SessionState } from '@aieditor/shared';
import { envVar } from '@aieditor/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { writeScenarioFiles } from '../../../scripts/qa-seed.mjs';
import { EventBus } from '../src/core/events.ts';
import { createLogger } from '../src/core/log.ts';
import { ClaudeNativeBackend } from '../src/modules/agents/claude-native/backend.ts';
import { ENTER, LONG_PASTE_LEAD, PASTE_END, PASTE_START } from '../src/modules/agents/claude-native/gate.ts';
import { HookRouter } from '../src/modules/agents/claude-native/hooks.ts';
import { resolveLaunch } from '../src/modules/agents/launch.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { SettingsStore } from '../src/modules/settings/store.ts';
import { TerminalService } from '../src/modules/terminal/service.ts';
import { FakePty, tui } from './claude-native-helpers.ts';
import { eventually } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const log = createLogger('test', true);

interface Rig {
  reg: LiveSessionRegistry;
  backend: ClaudeNativeBackend;
  terminals: TerminalService;
  server: Server;
  cwd: string;
  dataDir: string;
  gateLog: string;
  asked: PermissionRequest[];
  /** Finished turns per session: running/waiting → idle. */
  turns: Map<string, number>;
  answer: (p: PermissionRequest) => 'allow' | 'deny' | 'hold';
}

const rigs: Rig[] = [];
afterEach(async () => {
  for (const r of rigs.splice(0)) {
    await r.reg.stopAll();
    r.terminals.stopAll();
    await new Promise((res) => r.server.close(res));
  }
});

async function rig(speed = '0', trusted = true, pty?: FakePty): Promise<Rig> {
  const cwd = await tempDir('w3-mock-repo-');
  writeScenarioFiles(cwd);
  const dir = await tempDir('w3-mock-data-');
  const gateLog = path.join(dir, 'gate.log');
  const bus = new EventBus();
  const settings = new SettingsStore(dir);
  await settings.load();
  const reg = new LiveSessionRegistry({ dataDir: dir, bus, log, settings });
  await reg.load();
  const hooks = new HookRouter(log);
  const server = createServer((req, res) => {
    void Promise.resolve(hooks.route(req, res)).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  const port = (server.address() as AddressInfo).port;
  const terminals = new TerminalService(bus, log);
  const backend = new ClaudeNativeBackend({
    terminals,
    hooks,
    log,
    dataDir: dir,
    baseUrl: () => `http://127.0.0.1:${port}`,
    ...(pty ? { spawn: () => pty } : {}),
    resolveLaunch: () => {
      const l = resolveLaunch('claude-native', { env: { ...process.env, [envVar('MOCK_AGENTS')]: '1' } });
      return {
        ...l,
        env: {
          ...l.env,
          MOCK_SPEED: speed,
          MOCK_TRUST: trusted ? '1' : '0',
          MOCK_LOG: gateLog,
          MOCK_STATE_DIR: path.join(dir, 'state'),
          CLAUDE_CONFIG_DIR: path.join(dir, 'claude'),
        },
      };
    },
  });
  reg.registerBackend(backend);
  const r: Rig = {
    backend,
    reg,
    terminals,
    server,
    cwd,
    dataDir: dir,
    gateLog,
    asked: [],
    turns: new Map(),
    answer: () => 'allow',
  };
  const busy = new Set<string>();
  bus.onAny((topic, data) => {
    if (topic === 'session.updated') {
      const s = data as { id: string; state: SessionState };
      if (s.state === 'running' || s.state === 'waiting') busy.add(s.id);
      else if (s.state === 'idle' && busy.delete(s.id)) r.turns.set(s.id, (r.turns.get(s.id) ?? 0) + 1);
    }
    if (topic !== 'permission.requested') return;
    const p = data as PermissionRequest;
    r.asked.push(p);
    // Questions need answers (permission.answer): the test answers them itself.
    if (p.questions) return;
    const how = r.answer(p);
    if (how === 'hold') return;
    const opt = p.options.find((o) => o.kind === (how === 'allow' ? 'allow_once' : 'reject_once'));
    if (opt) void reg.respondPermission(p.id, opt.id, 'desktop');
  });
  rigs.push(r);
  return r;
}

const violations = (r: Rig) =>
  existsSync(r.gateLog)
    ? readFileSync(r.gateLog, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
/**
 * Wait for the session's `n`th finished turn (the session is idle before Claude takes a prompt) while it is
 * still idle, so a momentary idle mid-turn does not count. Bounded so two turns fit in one test's timeout.
 */
async function turn(r: Rig, id: string, n: number, timeoutMs = 25_000) {
  await eventually(() => (r.turns.get(id) ?? 0) >= n && r.reg.get(id)?.state === 'idle', {
    timeoutMs,
    what: `turn ${n}`,
  }).catch((e: Error) => {
    const systems = r.reg.items(id).filter((i) => i.kind === 'system');
    throw new Error(`${e.message} (state ${r.reg.get(id)?.state}): ${JSON.stringify(systems)}`);
  });
}
const tools = (items: ChatItem[]) => items.flatMap((i) => (i.kind === 'tool' ? [i.toolCall] : []));

async function start(r: Rig, prompt: string, mode: ApprovalMode = 'ask') {
  const s = await r.reg.create({
    repoId: 'tide',
    cwd: r.cwd,
    provider: 'claude',
    backend: 'claude-native',
    mode,
    prompt,
  });
  return s.id;
}

it('records a revised desktop chat send after discarding a returned Claude draft', async () => {
  const pty = new FakePty();
  const r = await rig('0', true, pty);
  const original = 'Describe a blue square.';
  const revised = 'Describe a green circle.';
  const id = await start(r, original);
  const session = await eventually(() => (r.backend.session(id)?.pid ? r.backend.session(id) : undefined));
  const signal = new AbortController().signal;
  const users = () => r.reg.items(id).filter((it) => it.kind === 'user');
  const attempts: string[] = [];
  let paste = '';
  pty.onWrite = (data) => {
    if (data.startsWith(PASTE_START)) paste = data.slice(PASTE_START.length, -PASTE_END.length);
    else if (data === ENTER && paste) {
      const prompt = paste;
      paste = '';
      attempts.push(prompt);
      void session.onHook({ hook_event_name: 'UserPromptSubmit', prompt }, signal);
    } else if (data === '\x1b[B\r') pty.emit(tui({ input: attempts[0]?.replaceAll('\n', '\r\n') }));
    else if (data === '\x03') pty.emit(tui());
  };
  pty.emit(tui());
  await session.onHook({ hook_event_name: 'SessionStart' }, signal);
  await eventually(() => users().some((it) => it.delivery === 'sent'));
  pty.emit(
    tui({
      dialog: [' Details: [cyber]', ' ❯ 1. Switch to Opus 4.8', '   2. Edit prompt and retry with Opus 5.6'],
    }),
  );
  const dialog = (await session.attention()).dialog!;
  await session.answerDialog(dialog.reply!.id, { option: 2 });
  const draft = await eventually(async () => (await session.attention()).returnedDraft);
  await session.answerDialog(draft.id, { discardReturnedDraft: true });
  expect(r.reg.get(id)?.state).toBe('idle');

  await r.reg.prompt(id, revised, 'desktop', undefined, false, 'revised-chat-send');
  await eventually(() =>
    users().some((it) => it.clientSendId === 'revised-chat-send' && it.delivery === 'sent'),
  );
  await session.onHook({ hook_event_name: 'Stop', last_assistant_message: 'A green circle.' }, signal);
  expect(users().map((it) => [it.text, it.delivery])).toEqual([
    [original, 'sent'],
    [revised, 'sent'],
  ]);
  expect(attempts).toEqual([expect.stringContaining(original), revised]);
  expect(r.reg.get(id)?.state).toBe('idle');
  expect((await session.attention()).queued).toBeNull();
});

describe('W3 × W0 claude-tui (real PTY)', () => {
  it('the mock knows the gate’s rule-6 lead line', () => {
    const src = readFileSync(path.join(ROOT, 'packages/mock-agent/src/tui/claude-tui.ts'), 'utf8');
    expect(src).toContain(`DAEMON_LONG_PASTE_LEAD = '${LONG_PASTE_LEAD}'`);
  });

  it('probe: installed, mock', async () => {
    const r = await rig();
    const info = (await r.reg.probeAll(true)).find((i) => i.backend === 'claude-native');
    expect(info).toMatchObject({ installed: true, mock: true });
  });

  it('declining folder trust stops Claude without a crash or losing the unsent task', async () => {
    const r = await rig('0', false);
    const id = await start(r, '#scenario:chat hello');
    const d = await eventually(async () => (await r.backend.attention(id))?.dialog);
    expect(d.options.map((o) => o.label)).toEqual(['Yes, proceed', 'No, exit']);
    await r.backend.session(id)!.answerDialog(d.reply!.id, { option: 2 });
    await eventually(() => ['error', 'stopped'].includes(r.reg.get(id)!.state));
    expect(r.reg.get(id)?.state).toBe('stopped');
    await eventually(() => r.reg.items(id).some((i) => i.kind === 'user' && i.delivery === 'not-sent'));
    expect(r.reg.items(id).some((i) => i.kind === 'system' && i.level === 'error')).toBe(false);
    expect(await r.backend.attention(id)).toBeNull();
    expect(violations(r)).toEqual([]);
  }, 15_000);

  it('removes just one queued task without answering trust, then sends the other once', async () => {
    const r = await rig('0', false);
    const id = await start(r, '#scenario:chat remove me');
    const d = await eventually(async () => (await r.backend.attention(id))?.dialog);
    const first = r.reg.items(id).find((i) => i.kind === 'user')!;
    await r.reg.prompt(id, '#scenario:chat keep me', 'desktop');
    await r.reg.unsent(id, first.id, 'discard');
    expect((await r.backend.attention(id))?.dialog?.reply?.id).toBe(d.reply!.id);
    await r.backend.session(id)!.answerDialog(d.reply!.id, { option: 1 });
    await eventually(() => r.reg.items(id).some((i) => i.kind === 'user' && i.delivery === 'sent'));
    expect(
      r.reg
        .items(id)
        .filter((i) => i.kind === 'user')
        .map((i) => i.delivery),
    ).toEqual(['discarded', 'sent']);
    expect(violations(r)).toEqual([]);
  }, 15_000);

  it('initial task, approvals from the app, a second prompt: tools reach the registry, MOCK_LOG stays empty', async () => {
    const r = await rig();
    const id = await start(r, '#scenario:default Draw the tide curve');
    await turn(r, id, 1);
    const first = r.reg.items(id);
    expect(first.filter((i) => i.kind === 'user')).toHaveLength(1);
    const calls = tools(first);
    expect(calls.length).toBeGreaterThan(0);
    expect(r.asked.length).toBeGreaterThan(0);

    await r.reg.prompt(id, 'and the legend too', 'desktop');
    await turn(r, id, 2);
    expect(r.reg.items(id).filter((i) => i.kind === 'user')).toHaveLength(2);
    expect(violations(r)).toEqual([]);
  }, 60_000);

  it('AskUserQuestion: a question card, answered from the app, completes the tool with that answer', async () => {
    const r = await rig();
    const id = await start(r, '#scenario:question', 'accept-edits');
    await eventually(() => r.asked.some((p) => p.questions), { timeoutMs: 20_000, what: 'question card' });
    const q = r.asked.find((p) => p.questions) as PermissionRequest;
    expect(q).toMatchObject({
      kind: 'question',
      title: 'Which station should the chart use?',
      questions: [
        {
          question: 'Which station should the chart use?',
          header: 'Station',
          options: [
            { label: 'Boston, MA (8443970)', description: 'The harbor gauge in the city.' },
            { label: 'Boston Light (8443725)', description: 'The lighthouse gauge offshore.' },
          ],
          multiSelect: false,
        },
      ],
    });
    await r.reg.answerQuestion(
      q.id,
      { 'Which station should the chart use?': 'Boston Light (8443725)' },
      'desktop',
    );
    await turn(r, id, 1);
    const asked = tools(r.reg.items(id)).find((t) => t.title.startsWith('AskUserQuestion'));
    expect(asked).toMatchObject({ status: 'completed', output: 'Station → Boston Light (8443725)' });
    expect(r.reg.permissions(id)).toEqual([]);
    expect(r.reg.items(id).at(-1)).toMatchObject({ kind: 'agent' });
    expect(violations(r)).toEqual([]);
  }, 60_000);

  it('status line → <dataDir>/usage/claude/<id>.json (W7 usage strip); the user’s own statusLine still runs, untouched', async () => {
    const r = await rig();
    // The user's own Claude settings (CLAUDE_CONFIG_DIR of the rig) with a statusLine of their own.
    const userDir = path.join(r.dataDir, 'claude');
    const marker = path.join(r.dataDir, 'user-statusline.json');
    await mkdir(userDir, { recursive: true });
    const userSettings = JSON.stringify({ statusLine: { type: 'command', command: `cat > "${marker}"` } });
    await writeFile(path.join(userDir, 'settings.json'), userSettings);

    const id = await start(r, '#scenario:chat hello');
    await turn(r, id, 1);
    const file = path.join(r.dataDir, 'usage', 'claude', `${id}.json`);
    const end = Date.now() + 10_000;
    while (!existsSync(file) || !existsSync(marker)) {
      if (Date.now() > end)
        throw new Error(`no status-line output (${existsSync(file)}, ${existsSync(marker)})`);
      await new Promise((res) => setTimeout(res, 50));
    }
    const status = JSON.parse(readFileSync(file, 'utf8'));
    expect(status.rate_limits.five_hour.used_percentage).toEqual(expect.any(Number));
    expect(status.rate_limits.seven_day.used_percentage).toEqual(expect.any(Number));
    expect(status.context_window.total_input_tokens).toBeGreaterThan(0);
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toMatchObject({ session_id: expect.any(String) });
    expect(readFileSync(path.join(userDir, 'settings.json'), 'utf8')).toBe(userSettings);
    expect(violations(r)).toEqual([]);
  }, 40_000);

  it('interrupts a running tool for a slash message and delivers the following phone message', async () => {
    const r = await rig('1');
    const id = await start(r, '#scenario:long-output', 'yolo');
    const users = () => r.reg.items(id).filter((i) => i.kind === 'user');
    await eventually(() => tools(r.reg.items(id)).some((call) => call.status === 'running'), {
      timeoutMs: 15_000,
      what: 'the first tool to start',
    });
    const slash = '/delegate then verify #scenario:chat';
    const followUp = '#scenario:chat check the result';
    await Promise.all([r.reg.prompt(id, slash, 'desktop'), r.reg.prompt(id, followUp, 'device')]);
    await eventually(
      () =>
        users().slice(1).length === 2 &&
        users()
          .slice(1)
          .every((u) => u.delivery === 'sent'),
      {
        timeoutMs: 12_000,
        what: 'both follow-ups while the original command would still be running',
      },
    );
    expect(
      users()
        .slice(1)
        .map((u) => u.text),
    ).toEqual([slash, followUp]);
    expect(tools(r.reg.items(id)).some((call) => call.status === 'cancelled')).toBe(true);
    expect(r.reg.items(id).some((i) => i.kind === 'system' && i.code === 'stopped')).toBe(false);
    expect(violations(r)).toEqual([]);
  }, 50_000);

  it('a second message right after the first waits behind it: neither is left in the input box', async () => {
    const r = await rig('1');
    const id = await start(r, '#scenario:chat hello', 'yolo');
    await r.reg.waitFor(id, ['idle'], { timeoutMs: 15_000 });
    const sent = () =>
      r.reg
        .items(id)
        .filter((i) => i.kind === 'user')
        .slice(1);
    const first = '#scenario:chat the first one';
    const second = '#scenario:chat the second one';
    await r.reg.prompt(id, first, 'desktop');
    // Claude has the first and has not begun to answer: Esc now would put it back in the input box.
    await eventually(() => sent()[0]?.kind === 'user' && sent()[0]?.delivery === 'sent', { timeoutMs: 5000 });
    await r.reg.prompt(id, second, 'desktop');
    await eventually(
      () => sent().length === 2 && sent().every((u) => u.kind === 'user' && u.delivery === 'sent'),
      {
        timeoutMs: 12_000,
        what: 'both messages to be taken by Claude',
      },
    );
    await r.reg.waitFor(id, ['idle'], { timeoutMs: 15_000 });
    expect(r.reg.items(id).filter((i) => i.kind === 'system' && i.code === 'prompt-not-sent')).toEqual([]);
    expect(violations(r)).toEqual([]);
  }, 50_000);

  it('risky prompt text (leading !, leading /, multi-line) is delivered as text, not run', async () => {
    const r = await rig();
    const id = await start(r, '!rm -rf build', 'accept-edits');
    await turn(r, id, 1);
    await r.reg.prompt(id, '/clear the cache\nthen run the tests\n\n#scenario:chat', 'desktop');
    await turn(r, id, 2);
    const users = r.reg.items(id).filter((i) => i.kind === 'user');
    expect(users).toHaveLength(2);
    expect(violations(r)).toEqual([]);
  }, 60_000);
});
