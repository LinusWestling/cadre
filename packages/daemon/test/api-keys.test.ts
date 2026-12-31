import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { envVar, HARNESSES, harnessArgv } from '@aieditor/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../src/core/log.ts';
import { AcpBackend } from '../src/modules/agents/acp/backend.ts';
import { ACP_PROFILES } from '../src/modules/agents/acp/profiles.ts';
import { ApiKeys } from '../src/modules/agents/apiKeys.ts';
import { registerAgents } from '../src/modules/agents/index.ts';
import { launcherFor } from '../src/modules/agents/launch.ts';
import type { TerminalHost } from '../src/modules/terminal/index.ts';
import { FIXTURE } from './support/acp.ts';
import { device, testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';

const KEY = 'sk-test-0123456789';
const log = createLogger('test', true);
const posix = it.skipIf(process.platform === 'win32');

/** CLIs that only write down how they were called, on a PATH of their own. */
async function clis(...names: string[]) {
  const dir = await tempDir();
  const calls = path.join(dir, 'calls.txt');
  for (const name of names) {
    const file = path.join(dir, name);
    writeFileSync(
      file,
      `#!/bin/sh
[ "$2" = "--with-api-key" ] && in=$(cat)
echo "${name} $* | stdin=$in | env=$MCODE_PROVIDER_API_KEY$XAI_API_KEY$OPENAI_API_KEY" >> "${calls}"
echo "bad key $in$MCODE_PROVIDER_API_KEY" >&2
[ -n "$FAKE_HANG" ] && exec sleep 15
exit \${FAKE_EXIT:-0}
`,
    );
    chmodSync(file, 0o755);
  }
  await onlyFakes(`${dir}:/bin:/usr/bin`);
  return { calls: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []) };
}

/** Off the mock agents, with nothing real within reach: neither on PATH nor in the home folder. */
async function onlyFakes(PATH: string) {
  vi.stubEnv(envVar('MOCK_AGENTS'), '');
  vi.stubEnv('PATH', PATH);
  vi.stubEnv('HOME', await tempDir());
  // The fakes write these down, and the developer may have their own.
  for (const name of ['OPENAI_API_KEY', 'XAI_API_KEY', 'MCODE_PROVIDER_API_KEY']) vi.stubEnv(name, '');
}

async function store() {
  const file = path.join(await tempDir(), 'agent-keys.json');
  const keys = new ApiKeys(file, log);
  const launch = launcherFor({ get: () => ({ backends: {} }) }, (id) => keys.env(id));
  return { file, keys, launch };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('API keys', () => {
  posix('keeps a key in a private file and gives it only to its own CLI, also after a restart', async () => {
    await clis('vibe-acp', 'kimi');
    const { file, keys, launch } = await store();
    await keys.set('mistral-acp', KEY, launch('mistral-acp'));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(launch('kimi-acp').env).toBeUndefined();

    const again = new ApiKeys(file, log);
    expect(again.env('mistral-acp')).toEqual({ MISTRAL_API_KEY: KEY, VIBE_AUTH_MECHANISM: 'api_key' });
    await again.set('mistral-acp', null, launch('mistral-acp'));
    expect(again.env('mistral-acp')).toBeNull();
    expect(readFileSync(file, 'utf8')).not.toContain(KEY);
  });

  posix('hands the key to a CLI that keeps it itself, never on the command line or in our file', async () => {
    const { calls } = await clis('codex', 'codex-acp', 'mcode');
    const { file, keys, launch } = await store();
    await keys.set('codex-acp', KEY, launch('codex-acp'));
    await keys.set('minimax-acp', KEY, launch('minimax-acp'));
    await keys.set('codex-acp', null, launch('codex-acp'));
    await keys.set('minimax-acp', null, launch('minimax-acp'));
    expect(calls()).toEqual([
      `codex login --with-api-key | stdin=${KEY} | env=`,
      `mcode provider set-minimax-key | stdin= | env=${KEY}`,
      'codex logout | stdin= | env=',
      'mcode provider use token-plan | stdin= | env=',
    ]);
    expect(existsSync(file)).toBe(false);
  });

  posix('signs Grok out of its account for the key, and keeps none when that fails', async () => {
    const { calls } = await clis('grok');
    const { file, keys, launch } = await store();
    vi.stubEnv('FAKE_EXIT', '3');
    await expect(keys.set('grok-acp', KEY, launch('grok-acp'))).rejects.toThrow('code 3');
    expect(keys.env('grok-acp')).toBeNull();
    expect(readFileSync(file, 'utf8')).not.toContain(KEY);
    vi.stubEnv('FAKE_EXIT', '0');
    await keys.set('grok-acp', KEY, launch('grok-acp'));
    expect(keys.env('grok-acp')).toEqual({ XAI_API_KEY: KEY });
    expect(calls()).toEqual(['grok logout | stdin= | env=', 'grok logout | stdin= | env=']);
  });

  posix('ends a key command that still runs when the app closes', async () => {
    const { calls } = await clis('codex', 'codex-acp');
    const { keys, launch } = await store();
    vi.stubEnv('FAKE_HANG', '1');
    const saving = expect(keys.set('codex-acp', KEY, launch('codex-acp'))).rejects.toThrow('stopped before');
    await eventually(() => calls().length === 1);
    await keys.stop();
    await saving;
    await expect(keys.set('codex-acp', null, launch('codex-acp'))).rejects.toThrow('closing');
    expect(calls()).toHaveLength(1);
  });

  posix('does not repeat the key when the CLI refuses it', async () => {
    await clis('codex', 'codex-acp');
    const { keys, launch } = await store();
    vi.stubEnv('FAKE_EXIT', '1');
    const error = await keys.set('codex-acp', KEY, launch('codex-acp')).catch((e: Error) => e);
    expect(String(error)).toContain('Codex did not accept the change');
    expect(String(error)).not.toContain(KEY);
  });

  it('refuses an agent without API keys and one that is not installed', async () => {
    await onlyFakes(await tempDir());
    const { keys, launch } = await store();
    await expect(keys.set('copilot-acp', KEY, launch('copilot-acp'))).rejects.toThrow('does not take');
    await expect(keys.set('mistral-acp', KEY, launch('mistral-acp'))).rejects.toThrow('Install the agent');
  });

  it('removes a key from our file also when its CLI is gone, and says there is one', async () => {
    await onlyFakes(await tempDir());
    const { keys, launch } = await store();
    await keys.set('mistral-acp', KEY, { ...launch('mistral-acp'), installed: true });
    const agent = new AcpBackend(ACP_PROFILES['mistral-acp'], {
      resolveLaunch: () => launch('mistral-acp'),
      log,
      appVersion: 'test',
    });
    expect(await agent.probe()).toMatchObject({ installed: false, savedKey: true });
    await keys.set('mistral-acp', null, launch('mistral-acp'));
    expect(keys.env('mistral-acp')).toBeNull();
    expect((await agent.probe()).savedKey).toBeUndefined();
  });

  it('still says there is a key when the CLI does not start', async () => {
    const broken = new AcpBackend(ACP_PROFILES['mistral-acp'], {
      resolveLaunch: () => ({ command: process.execPath, args: ['-e', ''], mock: false, keyed: true }),
      log,
      appVersion: 'test',
      timeouts: { kill: 500 },
    });
    expect(await broken.probe()).toMatchObject({ installed: true, savedKey: true });
  });

  it('asks MiniMax about the profile its key was saved in', () => {
    const check = HARNESSES['minimax-acp'].apiKey?.check;
    const launch = { command: 'mcode', args: ['acp', '--profile', 'work'] };
    expect(check && harnessArgv('minimax-acp', check.command, launch).join(' ')).toMatch(
      /^mcode (?=.*--profile work)(?=.*provider list)(?!.*acp)/,
    );
  });

  posix('leaves the real CLIs alone in a run with mock agents', async () => {
    const { calls } = await clis('codex', 'grok');
    vi.stubEnv(envVar('MOCK_AGENTS'), '1');
    const { keys, launch } = await store();
    await keys.set('codex-acp', KEY, launch('codex-acp'));
    await keys.set('grok-acp', KEY, launch('grok-acp'));
    expect(calls()).toEqual([]);
    expect(launch('codex-acp').keyed).toBe(true);
  });

  it('is set from the desktop only, and the answer does not hold the key', async () => {
    vi.stubEnv(envVar('MOCK_AGENTS'), '1');
    const { ctx, router, call } = await testContext();
    registerAgents(router, ctx, { terminals: {} as TerminalHost });
    const set = (key: string | null, caller?: typeof device) =>
      call('agents.setApiKey', { backend: 'gemini-cli-acp', key }, caller);
    expect(JSON.stringify(await set(KEY, device))).toContain('forbidden');
    expect(JSON.stringify(await set('two words'))).toContain('bad_request');
    const answer = JSON.stringify(await set(` ${KEY} `));
    expect(answer).not.toContain('error');
    expect(answer).not.toContain(KEY);
  });

  it('reports a CLI that cannot name its sign-in as running on the saved key', async () => {
    const probe = (keyed: boolean) =>
      new AcpBackend(ACP_PROFILES['mistral-acp'], {
        resolveLaunch: () => ({ command: process.execPath, args: [FIXTURE], mock: false, keyed }),
        log,
        appVersion: 'test',
        timeouts: { kill: 500 },
      }).probe();
    const [keyed, plain] = await Promise.all([probe(true), probe(false)]);
    expect(keyed).toMatchObject({ login: { status: 'signed-in', method: 'api-key' }, savedKey: true });
    expect(plain.login.method).toBe('subscription');
    expect(plain.savedKey).toBeUndefined();
  }, 20_000);

  it('recognises which source MiniMax uses', () => {
    const { active } = HARNESSES['minimax-acp'].apiKey?.check ?? {};
    expect(active?.test('  minimax_oauth\tenabled\tmanaged login\n* minimax_api\tactive\tsk-a****0000')).toBe(
      true,
    );
    expect(active?.test('* minimax_oauth\tactive\tmanaged login\n  minimax_api\tenabled\tsk-a****0000')).toBe(
      false,
    );
  });
});
