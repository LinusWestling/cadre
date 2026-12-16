import { existsSync } from 'node:fs';
import { envVar, PROVIDERS, type ProviderId } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { resolveAccountLaunch, resolveLaunch } from '../src/modules/agents/launch.ts';
import { makeHarness } from './skills-harness.ts';

it('cleanup stops what the modules started, like the daemon does', async () => {
  const h = await makeHarness();
  let stopped = 0;
  h.ctx.onStop.push(() => {
    stopped += 1;
  });
  await h.cleanup();
  expect(stopped).toBe(1);
  expect(h.ctx.onStop).toHaveLength(0);
});

it('cleanup goes on after a stop hook that fails, and reports it', async () => {
  const home = process.env[envVar('HOME_OVERRIDE')];
  const h = await makeHarness();
  let stopped = false;
  h.ctx.onStop.push(
    () => Promise.reject(new Error('hook failed')),
    () => {
      stopped = true;
    },
  );
  await expect(h.cleanup()).rejects.toThrow('hook failed');
  expect(stopped).toBe(true);
  expect(process.env[envVar('HOME_OVERRIDE')]).toBe(home);
  expect(existsSync(h.dataDir)).toBe(false);
});

it('tests never start the agent CLIs installed on this computer', () => {
  for (const p of Object.keys(PROVIDERS) as ProviderId[])
    for (const backend of PROVIDERS[p].backends) expect(resolveLaunch(backend).mock, backend).toBe(true);
  for (const p of ['claude', 'codex', 'kimi', 'minimax'] as const)
    expect(resolveAccountLaunch(p), p).toBeNull();
});
