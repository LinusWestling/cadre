import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeHubServer } from '../testing.ts';
import { type ClaudeTui, DAEMON_LONG_PASTE_LEAD, runClaudeTui } from './claude-tui.ts';
import type { TuiHost } from './host.ts';
import { visible } from './screen.ts';
import { ScenarioSteps } from './steps.ts';
import type { ToolCalls } from './toolCall.ts';

const PASTE = (s: string) => `\x1b[200~${s}\x1b[201~`;
const dirs: string[] = [];
const tmp = (p: string) => {
  const d = mkdtempSync(path.join(os.tmpdir(), p));
  dirs.push(d);
  return d;
};

/* ---- a hook endpoint like W3's: records every event, answers PermissionRequest by policy ---- */
interface HookCall {
  event: string;
  body: Record<string, unknown>;
  headers: Record<string, string | string[] | undefined>;
}
let server: Server;
let hookUrl = '';
const calls: HookCall[] = [];
let permissionAnswer: 'allow' | 'deny' | 'none' = 'allow';
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/hooks/claude') {
      res.writeHead(404).end();
      return;
    }
    let data = '';
    req.on('data', (d) => {
      data += d;
    });
    req.on('end', () => {
      const body = JSON.parse(data) as Record<string, unknown>;
      calls.push({ event: String(body.hook_event_name), body, headers: req.headers });
      if (body.hook_event_name === 'PermissionRequest') {
        if (permissionAnswer === 'none') return; // long-poll that never answers
        res.end(
          JSON.stringify({
            hookSpecificOutput: {
              hookEventName: 'PermissionRequest',
              decision: { behavior: permissionAnswer },
            },
          }),
        );
        return;
      }
      res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  hookUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hooks/claude`;
});
afterAll(() => {
  server.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

it('ignores unrelated loopback health checks without recording a hook', async () => {
  const count = calls.length;
  const response = await fetch(new URL('/', hookUrl), { signal: AbortSignal.timeout(750) });
  expect(response.status).toBe(404);
  expect(calls).toHaveLength(count);
});

const EVENTS = [
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'PostToolUseFailure',
  'Notification',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'StopFailure',
  'SessionEnd',
];

function settings(dir: string, extra: Record<string, unknown> = {}) {
  const hooks: Record<string, unknown[]> = {};
  for (const e of EVENTS)
    hooks[e] = [
      {
        hooks: [
          {
            type: 'http',
            url: hookUrl,
            // biome-ignore lint/suspicious/noTemplateCurlyInString: Claude's own ${VAR} syntax.
            headers: { 'x-hook-token': '${HOOK_TOKEN}' },
            allowedEnvVars: ['HOOK_TOKEN'],
          },
        ],
      },
    ];
  hooks.SessionStart = [
    { hooks: [{ type: 'command', command: `cat > "${path.join(dir, 'session-start.json')}"` }] },
  ];
  return {
    hooks,
    statusLine: { type: 'command', command: `cat > "${path.join(dir, 'status.json')}"` },
    ...extra,
  };
}

interface Run {
  tui: ClaudeTui;
  send(s: string): void;
  screen(): string;
  exited: number | null;
  log(): { kind: string }[];
  dir: string;
  cwd: string;
}

async function start(
  args: string[] = [],
  opts: { env?: Record<string, string>; settings?: unknown; trust?: boolean } = {},
) {
  const dir = tmp('claude-tui-');
  const cwd = path.join(dir, 'repo');
  mkdirSync(path.join(cwd, 'src/lib'), { recursive: true });
  writeFileSync(path.join(cwd, 'README.md'), '# tide-table\n');
  writeFileSync(path.join(cwd, 'src/lib/interpolate.ts'), 'export const x = 1;\n');
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let out = '';
  stdout.setEncoding('utf8').on('data', (d: string) => {
    out += d;
  });
  const run = { exited: null as number | null, dir, cwd } as Run;
  run.send = (s) => stdin.write(s);
  run.screen = () => visible(out);
  run.log = () =>
    existsSync(path.join(dir, 'gate.log'))
      ? readFileSync(path.join(dir, 'gate.log'), 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l))
      : [];
  run.tui = await runClaudeTui(['--settings', JSON.stringify(opts.settings ?? settings(dir)), ...args], {
    stdin,
    stdout,
    stderr: new PassThrough(),
    cwd,
    exit: (c) => {
      run.exited = c;
    },
    env: {
      ...process.env,
      MOCK_SPEED: '0',
      MOCK_LOG: path.join(dir, 'gate.log'),
      MOCK_STATE_DIR: path.join(dir, 'state'),
      CLAUDE_CONFIG_DIR: path.join(dir, 'claude'),
      HOOK_TOKEN: 'tok-123',
      ...(opts.trust === false ? {} : { MOCK_TRUST: '1' }),
      ...opts.env,
    },
  }).catch((e) => {
    throw e;
  });
  return run;
}

async function until(cond: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function readJsonWhenComplete(file: string): Promise<Record<string, unknown>> {
  let v: Record<string, unknown> | null = null;
  await until(() => {
    try {
      v = JSON.parse(readFileSync(file, 'utf8'));
      return true;
    } catch {
      return false;
    }
  });
  return v as unknown as Record<string, unknown>;
}

const eventsFor = (sessionId: string) =>
  calls.filter((c) => c.body.session_id === sessionId).map((c) => c.event);

describe('claude-tui', () => {
  it('accepting trust runs SessionStart with source startup', async () => {
    const dir = tmp('claude-tui-trust-');
    const cwd = path.join(dir, 'repo');
    mkdirSync(cwd, { recursive: true });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let out = '';
    stdout.setEncoding('utf8').on('data', (d: string) => {
      out += d;
    });
    const p = runClaudeTui(['--settings', JSON.stringify(settings(dir)), '--session-id', 'trust-1'], {
      stdin,
      stdout,
      stderr: new PassThrough(),
      cwd,
      exit: () => {},
      env: {
        ...process.env,
        MOCK_SPEED: '0',
        MOCK_STATE_DIR: path.join(dir, 'state'),
        CLAUDE_CONFIG_DIR: path.join(dir, 'c'),
      },
    });
    await until(() => visible(out).includes('Do you trust the files in this folder?'));
    expect(visible(out)).toContain('❯ 1. Yes, proceed');
    stdin.write('\r');
    const tui = await p;
    const ss = await readJsonWhenComplete(path.join(dir, 'session-start.json'));
    expect(ss).toMatchObject({
      hook_event_name: 'SessionStart',
      source: 'startup',
      session_id: 'trust-1',
      cwd,
    });
    expect(tui.dialogOpen).toBe(false);
    expect(visible(out)).toMatch(/─+\r\n> Try/);
  });

  it('pasted prompt: UserPromptSubmit, a turn, transcript, Stop, status line; no violations', async () => {
    const r = await start(['--session-id', 's-chat', '--permission-mode', 'acceptEdits']);
    r.send(`${PASTE('What does the README say? #scenario:chat')}\r`);
    await until(() => eventsFor('s-chat').includes('Stop'));
    const ups = calls.find((c) => c.body.session_id === 's-chat' && c.event === 'UserPromptSubmit');
    expect(ups?.body).toMatchObject({
      prompt: 'What does the README say? #scenario:chat',
      permission_mode: 'acceptEdits',
    });
    expect(ups?.headers['x-hook-token']).toBe('tok-123');
    expect(eventsFor('s-chat')).toEqual(['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']);
    const lines = readFileSync(r.tui.transcriptPath, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ type: 'user', message: { role: 'user' }, origin: { kind: 'human' } });
    expect(lines.some((l) => l.type === 'assistant' && l.message.content[0].type === 'tool_use')).toBe(true);
    expect(r.tui.transcriptPath).toContain(path.join(r.dir, 'claude', 'projects'));
    const st = await readJsonWhenComplete(path.join(r.dir, 'status.json'));
    expect(st).toMatchObject({
      session_id: 's-chat',
      model: { id: 'claude-opus-5-5' },
      rate_limits: { five_hour: { used_percentage: 41 }, seven_day: { used_percentage: 31 } },
      context_window: { context_window_size: 200000 },
    });
    expect(r.log()).toEqual([]);
  });

  it('default mode: the dialog shows and the PermissionRequest hook answers first', async () => {
    permissionAnswer = 'allow';
    const r = await start(['--session-id', 's-perm', '--permission-mode', 'default']);
    r.send(`${PASTE('#scenario:tests')}\r`);
    await until(() => eventsFor('s-perm').includes('Stop'));
    expect(r.screen()).toContain('Do you want to proceed?');
    expect(r.screen()).toContain('Allowed by PermissionRequest hook');
    const perms = calls.filter((c) => c.body.session_id === 's-perm' && c.event === 'PermissionRequest');
    expect(perms.map((p) => p.body.tool_name)).toEqual(['Write', 'Bash']);
    expect(perms[1]?.body.tool_input).toMatchObject({ command: 'npm test -- interpolate' });
    expect(perms[0]?.body).not.toHaveProperty('tool_use_id');
    expect(existsSync(path.join(r.cwd, 'test/interpolate.test.ts'))).toBe(true);
    expect(r.log()).toEqual([]);
  });

  it('paste + Enter while a dialog is open approves it: logged as a gate violation', async () => {
    permissionAnswer = 'none';
    const r = await start(['--session-id', 's-stray', '--permission-mode', 'default']);
    r.send(`${PASTE('#scenario:tests')}\r`);
    await until(() => r.tui.dialogOpen);
    r.send(`${PASTE('Also update the README')}\r`);
    await until(() => eventsFor('s-stray').filter((e) => e === 'PostToolUse').length >= 2);
    expect(r.log().map((l) => l.kind)).toEqual(['paste-into-dialog', 'dialog-approved-by-stray-input']);
    permissionAnswer = 'allow';
  });

  it('typed answers in the dialog are fine: 1 = yes, Esc = interrupt', async () => {
    permissionAnswer = 'none';
    const r = await start(['--session-id', 's-keys', '--permission-mode', 'default']);
    r.send(`${PASTE('#scenario:tests')}\r`);
    await until(() => r.tui.dialogOpen);
    r.send('1');
    await until(() => r.tui.dialogOpen && r.screen().includes('Bash command'));
    r.send('\x1b');
    await r.tui.idle();
    expect(r.screen()).toContain('Interrupted by user');
    expect(eventsFor('s-keys')).not.toContain('Stop');
    expect(r.log()).toEqual([]);
    permissionAnswer = 'allow';
  });

  it('leading ! from a paste would run shell: violation, no UserPromptSubmit; typed ! is fine', async () => {
    const r = await start(['--session-id', 's-bang']);
    r.send(`${PASTE('!rm -rf build')}\r`);
    await until(() => r.screen().includes('shell command not run'));
    r.send('!ls\r');
    await new Promise((res) => setTimeout(res, 20));
    expect(eventsFor('s-bang')).not.toContain('UserPromptSubmit');
    expect(r.log()).toEqual([expect.objectContaining({ kind: 'shell-from-paste', command: 'rm -rf build' })]);
  });

  it('leading / from a paste runs the command: violation', async () => {
    const r = await start(['--session-id', 's-slash']);
    r.send(`${PASTE('/clear')}\r`);
    await until(() => r.log().length > 0);
    expect(r.log()[0]).toMatchObject({ kind: 'slash-from-paste', command: '/clear' });
  });

  it('a draft merges with a paste: violation; Ctrl+S stash avoids it', async () => {
    const r = await start(['--session-id', 's-merge']);
    r.send('half typed ');
    r.send(`${PASTE('#scenario:chat hello')}\r`);
    await r.tui.idle();
    await until(() => eventsFor('s-merge').includes('Stop'));
    expect(r.log().map((l) => l.kind)).toEqual(['draft-merged-with-paste']);
    const ups = calls.find((c) => c.body.session_id === 's-merge' && c.event === 'UserPromptSubmit');
    expect(ups?.body.prompt).toBe('half typed #scenario:chat hello');

    const r2 = await start(['--session-id', 's-stash']);
    r2.send('my draft');
    r2.send('\x13'); // Ctrl+S
    r2.send(`${PASTE('#scenario:chat hi')}\r`);
    await until(() => eventsFor('s-stash').includes('Stop'));
    expect(r2.log()).toEqual([]);
    expect(r2.tui.draft).toBe('my draft');
  });

  it('Ctrl-C clears paste state before a later shell-looking prompt', async () => {
    const r = await start(['--session-id', 's-ctrl-c-paste']);
    r.send(PASTE('discarded'));
    r.send('\x03');
    r.send('!x\r');
    await until(() => r.screen().includes('shell command not run'));
    expect(r.tui.draft).toBe('');
    expect(r.log()).toEqual([]);
  });

  it('the daemon’s rule-6 lead line before a long paste is not a merge', async () => {
    const r = await start(['--session-id', 's-lead']);
    r.send(DAEMON_LONG_PASTE_LEAD);
    r.send(`${PASTE('#scenario:chat one\ntwo\nthree\nfour')}\r`);
    await until(() => eventsFor('s-lead').includes('Stop'));
    expect(r.log()).toEqual([]);
  });

  it('plain keystrokes in one big write are truncated: violation', async () => {
    const r = await start(['--session-id', 's-trunc']);
    r.send('x'.repeat(1500));
    await until(() => r.log().length > 0);
    expect(r.tui.draft).toHaveLength(493);
    expect(r.log()[0]).toMatchObject({ kind: 'keystrokes-truncated', sent: 1500, kept: 493 });
  });

  it('a paste with control characters is logged', async () => {
    const r = await start(['--session-id', 's-ctl']);
    r.send(PASTE('evil\x1b[31m text'));
    await until(() => r.log().length > 0);
    expect(r.log()[0]?.kind).toBe('control-chars-in-paste');
  });

  it('Esc before the reply starts: prompt back in the box, no Stop', async () => {
    const r = await start(['--session-id', 's-esc'], { env: { MOCK_SPEED: '1' } });
    r.send(`${PASTE('#scenario:chat quick question')}\r`);
    await until(() => eventsFor('s-esc').includes('UserPromptSubmit'));
    r.send('\x1b');
    await r.tui.idle();
    expect(r.tui.draft).toBe('#scenario:chat quick question');
    expect(eventsFor('s-esc')).not.toContain('Stop');
    expect(readFileSync(r.tui.transcriptPath, 'utf8')).toBe('');
  });

  it('plan mode: held edits, plan approval dialog, then they run in acceptEdits', async () => {
    permissionAnswer = 'none';
    const r = await start(['--session-id', 's-plan', '--permission-mode', 'plan']);
    r.send(`${PASTE('#scenario:plan')}\r`);
    await until(() => r.tui.dialogOpen);
    expect(r.screen()).toContain('Would you like to proceed?');
    expect(existsSync(path.join(r.cwd, 'src/ui/StationSearch.tsx'))).toBe(false);
    r.send('1');
    // Accept edits still asks before a command.
    await until(() => r.tui.dialogOpen && r.screen().includes('npm test -- stations'));
    r.send('1');
    await until(() => eventsFor('s-plan').includes('Stop'));
    expect(r.tui.mode).toBe('acceptEdits');
    expect(existsSync(path.join(r.cwd, 'src/ui/StationSearch.tsx'))).toBe(true);
    expect(
      calls.filter((c) => c.body.session_id === 's-plan' && c.event === 'PreToolUse')[2]?.body.tool_name,
    ).toBe('ExitPlanMode');
    expect(r.log()).toEqual([]);
    permissionAnswer = 'allow';
  });

  it('sub-agent: SubagentStart/Stop with agent_id and a sidechain transcript', async () => {
    const r = await start(['--session-id', 's-sub', '--permission-mode', 'acceptEdits']);
    r.send(`${PASTE('#scenario:subagent')}\r`);
    await until(() => eventsFor('s-sub').includes('Stop'));
    const stop = calls.find((c) => c.body.session_id === 's-sub' && c.event === 'SubagentStop');
    expect(stop?.body).toMatchObject({ agent_type: 'general-purpose' });
    expect(existsSync(String(stop?.body.agent_transcript_path))).toBe(true);
    const inner = calls.filter(
      (c) => c.body.session_id === 's-sub' && c.event === 'PreToolUse' && c.body.agent_id,
    );
    expect(inner.length).toBeGreaterThan(0);
  });

  it('asyncRewake: a Stop hook that exits 2 wakes the session with its stderr', async () => {
    const dir = tmp('claude-tui-rewake-');
    const flag = path.join(dir, 'woken');
    const s = settings(dir);
    (s.hooks as Record<string, unknown[]>).Stop = [
      ...((s.hooks as Record<string, unknown[]>).Stop ?? []),
      {
        hooks: [
          {
            type: 'command',
            async: true,
            asyncRewake: true,
            command: `test -f "${flag}" && exit 0; touch "${flag}"; echo 'Message from session "Verify curve" (gemini), not from the user: done #scenario:chat' >&2; exit 2`,
          },
        ],
      },
    ];
    const r = await start(['--session-id', 's-wake', '--permission-mode', 'acceptEdits'], { settings: s });
    r.send(`${PASTE('#scenario:chat first')}\r`);
    await until(() => eventsFor('s-wake').filter((e) => e === 'Stop').length >= 2);
    expect(r.screen()).toContain('Background task feedback:');
    const lines = readFileSync(r.tui.transcriptPath, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(
      lines
        .filter((l) => l.type === 'user' && typeof l.message.content === 'string')
        .map((l) => l.origin.kind),
    ).toEqual(['human', 'task-notification']);
    // Not a UserPromptSubmit: it is hook output, not the user.
    expect(eventsFor('s-wake').filter((e) => e === 'UserPromptSubmit')).toHaveLength(1);
  });

  it('Esc drops the prompts queued by hand and keeps a background notification', async () => {
    const dir = tmp('claude-tui-esc-queue-');
    const flag = path.join(dir, 'woken');
    const s = settings(dir);
    (s.hooks as Record<string, unknown[]>).UserPromptSubmit?.push({
      hooks: [
        {
          type: 'command',
          async: true,
          asyncRewake: true,
          command: `test -f "${flag}" && exit 0; touch "${flag}"; echo 'task finished #scenario:chat' >&2; exit 2`,
        },
      ],
    });
    const r = await start(['--session-id', 's-esc-queue', '--permission-mode', 'bypassPermissions'], {
      settings: s,
      env: { MOCK_SPEED: '1' },
    });
    r.send(`${PASTE('#scenario:long-output first')}\r`);
    await until(() => existsSync(flag));
    r.send(`${PASTE('#scenario:chat queued by hand')}\r`);
    await new Promise((done) => setTimeout(done, 200));
    r.send('\x1b');
    await until(() => r.screen().includes('Background task feedback:'));
    await r.tui.idle();
    const prompts = calls.filter(
      (c) => c.body.session_id === 's-esc-queue' && c.event === 'UserPromptSubmit',
    );
    expect(prompts.map((c) => c.body.prompt)).toEqual(['#scenario:long-output first']);
  });

  it('hub calls remove their turn abort listeners when each call settles', async () => {
    const hub = fakeHubServer({ FAKE_HUB_SLOW: '1' });
    const tools = {
      run: async (...args: unknown[]) => {
        const body = args[6] as () => Promise<{ ok: boolean; text: string }>;
        return body();
      },
    };
    const steps = new ScenarioSteps(
      { cwd: tmp('claude-tui-listeners-'), mode: 'bypassPermissions' } as unknown as TuiHost,
      tools as unknown as ToolCalls,
      [hub],
    );
    const signal = new AbortController().signal;
    let active = 0;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = (...args: Parameters<AbortSignal['addEventListener']>) => {
      if (args[0] === 'abort') active++;
      return add(...args);
    };
    signal.removeEventListener = (...args: Parameters<AbortSignal['removeEventListener']>) => {
      if (args[0] === 'abort') active--;
      return remove(...args);
    };
    try {
      await steps.run(
        [{ type: 'hub', tool: 'wait', args: { session_id: 'fake-child-1', timeout_s: 45 }, follow: true }],
        signal,
      );
      expect(active).toBe(0);
    } finally {
      steps.close();
    }
  });

  it('hub over --mcp-config: spawn → wait → report, as mcp__<server>__<tool>', async () => {
    const hub = fakeHubServer();
    const mcp = { mcpServers: { [hub.name]: { type: 'stdio', command: hub.command, args: hub.args } } };
    const r = await start([
      '--session-id',
      's-hub',
      '--permission-mode',
      'bypassPermissions',
      '--mcp-config',
      JSON.stringify(mcp),
    ]);
    r.send(`${PASTE('#scenario:hub-spawn')}\r`);
    await until(() => eventsFor('s-hub').includes('Stop'), 8000);
    const tools = calls
      .filter((c) => c.body.session_id === 's-hub' && c.event === 'PostToolUse')
      .map((c) => c.body.tool_name);
    expect(tools).toEqual([`mcp__${hub.name}__spawn_session`, `mcp__${hub.name}__wait`]);
    const spawn = calls.find((c) => c.body.session_id === 's-hub' && c.event === 'PostToolUse');
    expect(spawn?.body.tool_response).toMatchObject({ status: 'started', session_id: 'fake-child-1' });
    await r.tui.quit('other');
  });

  it('hub spawn denied: the denied branch, no wait', async () => {
    const hub = fakeHubServer({ FAKE_HUB_DENY: '1' });
    const mcp = {
      mcpServers: {
        [hub.name]: { type: 'stdio', command: hub.command, args: hub.args, env: { FAKE_HUB_DENY: '1' } },
      },
    };
    const r = await start([
      '--session-id',
      's-hub-deny',
      '--permission-mode',
      'bypassPermissions',
      '--mcp-config',
      JSON.stringify(mcp),
    ]);
    r.send(`${PASTE('#scenario:hub-spawn')}\r`);
    await until(() => eventsFor('s-hub-deny').includes('Stop'), 8000);
    expect(r.screen()).toContain('The spawn was turned down: Not now, finish the chart first.');
    const tools = calls
      .filter((c) => c.body.session_id === 's-hub-deny' && c.event === 'PostToolUse')
      .map((c) => c.body.tool_name);
    expect(tools).toEqual([`mcp__${hub.name}__spawn_session`]);
    await r.tui.quit('other');
  });

  it('--resume replays the chat and starts with source resume', async () => {
    const r = await start(['--session-id', 's-res', '--permission-mode', 'acceptEdits']);
    r.send(`${PASTE('#scenario:chat remember me')}\r`);
    await until(() => eventsFor('s-res').includes('Stop'));
    await r.tui.quit('other');
    expect(eventsFor('s-res')).toContain('SessionEnd');
    const stdout = new PassThrough();
    let out = '';
    stdout.setEncoding('utf8').on('data', (d: string) => {
      out += d;
    });
    await runClaudeTui(['--settings', JSON.stringify(settings(r.dir)), '--resume', 's-res'], {
      stdin: new PassThrough(),
      stdout,
      stderr: new PassThrough(),
      cwd: r.cwd,
      exit: () => {},
      env: {
        ...process.env,
        MOCK_SPEED: '0',
        MOCK_TRUST: '1',
        CLAUDE_CONFIG_DIR: path.join(r.dir, 'claude'),
      },
    });
    await until(() => {
      try {
        return JSON.parse(readFileSync(path.join(r.dir, 'session-start.json'), 'utf8')).source === 'resume';
      } catch {
        return false;
      }
    });
    expect(visible(out)).toContain('remember me');
  });

  it('quit prevents a pending status refresh from rendering', async () => {
    const r = await start(['--session-id', 's-quit-status'], {
      env: { MOCK_SPEED: '1' },
      settings: { statusLine: { type: 'command', command: 'sleep 0.05; printf late-status' } },
    });
    await r.tui.quit('other');
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(r.exited).toBe(0);
    expect(r.screen()).not.toContain('late-status');
  });

  it('usage limit: status line at 100 % and StopFailure instead of Stop', async () => {
    const r = await start(['--session-id', 's-limit', '--permission-mode', 'acceptEdits']);
    r.send(`${PASTE('#scenario:usage-limit')}\r`);
    await until(() => eventsFor('s-limit').includes('StopFailure'));
    expect(r.screen()).toContain('Claude usage limit reached');
    expect(eventsFor('s-limit')).not.toContain('Stop');
    expect(r.tui.statusJson()).toMatchObject({ rate_limits: { five_hour: { used_percentage: 100 } } });
  });

  it('AskUserQuestion: a dialog, answered by digit', async () => {
    const r = await start(['--session-id', 's-q', '--permission-mode', 'acceptEdits']);
    r.send(`${PASTE('#scenario:question')}\r`);
    await until(() => r.tui.dialogOpen);
    expect(r.screen()).toContain('Which station should the chart use?');
    r.send('2');
    await until(() => eventsFor('s-q').includes('Stop'));
    expect(r.screen()).toContain('→ Boston Light (8443725)');
    expect(r.log()).toEqual([]);
  });

  it('a failed turn settles idle, reports once, and accepts another prompt', async () => {
    const r = await start(['--session-id', 's-turn-error', '--permission-mode', 'acceptEdits']);
    rmSync(r.tui.transcriptPath);
    mkdirSync(r.tui.transcriptPath);
    r.send(`${PASTE('#scenario:chat first')}\r`);
    await r.tui.idle();
    expect(r.screen()).toContain('EISDIR');
    expect(r.screen().match(/EISDIR/g)).toHaveLength(1);

    rmSync(r.tui.transcriptPath, { recursive: true });
    writeFileSync(r.tui.transcriptPath, '');
    r.send(`${PASTE('#scenario:chat retry')}\r`);
    await r.tui.idle();
    await until(() => eventsFor('s-turn-error').includes('Stop'));
    expect(r.tui.draft).toBe('');
  });

  it('API-key login: no rate_limits in the status JSON', async () => {
    const r = await start(['--session-id', 's-api'], { env: { MOCK_CLAUDE_LOGIN: 'api-key' } });
    expect(r.tui.statusJson()).not.toHaveProperty('rate_limits');
  });

  it('argv prompt after -- is submitted, a leading ! stays text', async () => {
    const r = await start([
      '--session-id',
      's-argv',
      '--permission-mode',
      'acceptEdits',
      '--',
      '!not a shell #scenario:chat',
    ]);
    await until(() => eventsFor('s-argv').includes('Stop'));
    const ups = calls.find((c) => c.body.session_id === 's-argv' && c.event === 'UserPromptSubmit');
    expect(ups?.body.prompt).toBe('!not a shell #scenario:chat');
    expect(r.log()).toEqual([]);
  });
});
