// A hub message is a prompt nobody awaits (AcpSession.deliverHubMessage). When that turn fails (usage
// limit), the session must still leave `running`: the hub counts running children and refuses to archive.
import { execFileSync } from 'node:child_process';
import { cp, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BackendId, SessionState } from '@aieditor/shared';
import { envVar } from '@aieditor/shared';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import { createLogger } from '../src/core/log.ts';
import { AcpBackend } from '../src/modules/agents/acp/backend.ts';
import { ACP_PROFILES } from '../src/modules/agents/acp/profiles.ts';
import { resolveLaunch } from '../src/modules/agents/launch.ts';
import { isRunningChild } from '../src/modules/hub/policy.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { SettingsStore } from '../src/modules/settings/store.ts';
import { tempDir } from './support/tmp.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const log = createLogger('test', true);

let seed = '';
beforeAll(async () => {
  seed = await tempDir('hub-limit-seed-');
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/qa-seed.mjs'), '--out', seed], {
    stdio: 'ignore',
  });
}, 60_000);

const regs: LiveSessionRegistry[] = [];
afterEach(async () => {
  for (const r of regs.splice(0)) await r.stopAll();
});

async function rig() {
  const cwd = await tempDir('hub-limit-repo-');
  await cp(path.join(seed, 'tide-table'), cwd, { recursive: true });
  const dataDir = await tempDir('hub-limit-data-');
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    MOCK_STATE_DIR: await tempDir('hub-limit-state-'),
    MOCK_SPEED: '0',
  };
  const settings = new SettingsStore(dataDir);
  await settings.load();
  const usage: unknown[] = [];
  const reg = new LiveSessionRegistry({ dataDir, bus: new EventBus(), log, settings, env: () => env });
  await reg.load();
  reg.setUsageListener((_s, raw) => usage.push(raw));
  for (const profile of Object.values(ACP_PROFILES)) {
    reg.registerBackend(
      new AcpBackend(profile, {
        resolveLaunch: (b: BackendId) => resolveLaunch(b, { env: { ...env, [envVar('MOCK_AGENTS')]: '1' } }),
        log,
        appVersion: 'test',
        timeouts: { kill: 500 },
        env: () => env,
      }),
    );
  }
  regs.push(reg);
  return { reg, cwd, dataDir, usage };
}

const until = async (reg: LiveSessionRegistry, id: string, states: SessionState[]) => {
  await new Promise((r) => setTimeout(r, 40));
  return reg.waitFor(id, states, { timeoutMs: 15_000 });
};

describe('ACP hub message whose turn fails', () => {
  it('keeps only the direct message that arrived after the quota paused the CLI', async () => {
    const { reg, cwd, dataDir } = await rig();
    const parent = await reg.create({ repoId: 'tide', cwd, provider: 'codex', backend: 'codex-acp' });
    await until(reg, parent.id, ['idle']);
    const child = await reg.create({
      repoId: 'tide',
      cwd,
      provider: 'codex',
      backend: 'codex-acp',
      parentId: parent.id,
      origin: 'hub',
    });
    await until(reg, child.id, ['idle']);
    const direct = (text: string) =>
      reg.deliverHubMessage({ fromSessionId: parent.id, toSessionId: child.id, direction: 'message', text });
    expect(await direct('#scenario:usage-limit')).toMatchObject({ delivered: true });
    await until(reg, child.id, ['paused']);
    const result = await direct('follow up');
    expect(result).toMatchObject({ delivered: false, queued: true });
    await reg.stopAll();
    const saved = JSON.parse(await readFile(path.join(dataDir, 'sessions', `${child.id}.json`), 'utf8'));
    expect(saved.pendingHub).toEqual([
      { fromSessionId: parent.id, body: expect.stringContaining('follow up') },
    ]);
  }, 40_000);

  it('a usage limit on a hub task ends the turn: limit reached, not running, slot freed', async () => {
    const { reg, cwd, usage } = await rig();
    const parent = await reg.create({ repoId: 'tide', cwd, provider: 'codex', backend: 'codex-acp' });
    await until(reg, parent.id, ['idle']);
    const child = await reg.create({
      repoId: 'tide',
      cwd,
      provider: 'codex',
      backend: 'codex-acp',
      parentId: parent.id,
      origin: 'hub',
    });
    await until(reg, child.id, ['idle']);
    const task = (text: string) =>
      reg.deliverHubMessage({ fromSessionId: parent.id, toSessionId: child.id, direction: 'task', text });

    await task('#scenario:usage-limit');
    const s = await until(reg, child.id, ['paused']);
    expect(s.statusLine).toContain('Paused · usage limit until');
    expect(isRunningChild(s, new Set())).toBe(false);
    const limitCards = () => reg.items(child.id).filter((i) => i.kind === 'system' && i.code === 'limit');
    expect(limitCards()).toHaveLength(1);
    expect(usage.some((u) => (u as { limitHit?: unknown }).limitHit)).toBe(true);

    expect(await task('Follow up')).toMatchObject({ delivered: false, started: false, state: 'paused' });
    expect(limitCards()).toHaveLength(1);
  }, 40_000);
});
