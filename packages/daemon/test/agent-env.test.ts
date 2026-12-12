import { envVar } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { agentEnv } from '../src/modules/agents/env.ts';
import { ptyEnv } from '../src/modules/terminal/pty.ts';
import { listCheckouts, parseWorktreePorcelain } from '../src/modules/worktrees/checkouts.ts';
import { tempDir } from './support/tmp.ts';

describe('agentEnv (session children and ACP probes)', () => {
  it('keeps defined vars and drops every CLAUDE* var, CLAUDECODE included', () => {
    expect(
      agentEnv({ PATH: '/bin', HOME: '/h', CLAUDECODE: '1', CLAUDE_CONFIG_DIR: '/c', GONE: undefined }),
    ).toEqual({ PATH: '/bin', HOME: '/h' });
  });

  it("drops the app's own vars (the packaged flag, the desktop token) and keeps the hub vars", () => {
    expect(
      agentEnv({
        PATH: '/bin',
        [envVar('PACKAGED')]: '1',
        [envVar('DESKTOP_TOKEN')]: 'desk',
        [envVar('DATA_DIR')]: '/data',
        [envVar('MOCK_AGENTS')]: '1',
        [envVar('HUB_TOKEN')]: 'hub',
      }),
    ).toEqual({ PATH: '/bin', [envVar('HUB_TOKEN')]: 'hub' });
  });
});

describe('ptyEnv (terminal drawer)', () => {
  it("never gives a user terminal the app's own vars", () => {
    const env = ptyEnv({ PATH: '/bin', [envVar('PACKAGED')]: '1', [envVar('HUB_TOKEN')]: 'hub' });
    expect(env[envVar('PACKAGED')]).toBeUndefined();
    expect(env[envVar('HUB_TOKEN')]).toBeUndefined();
    expect(env.PATH).toBe('/bin');
  });
});

describe('checkout listing', () => {
  it('parses main and linked checkouts with branch metadata', () => {
    const out = [
      'worktree /r',
      'HEAD abc',
      'branch refs/heads/main',
      '',
      'worktree /r.wt/x',
      'HEAD def',
      'detached',
      'locked',
      '',
    ].join('\n');
    expect(parseWorktreePorcelain(out)).toEqual([
      { path: '/r', head: 'abc', branch: 'main', locked: false, bare: false, prunable: false },
      { path: '/r.wt/x', head: 'def', branch: null, locked: true, bare: false, prunable: false },
    ]);
  });

  it('rejects outside a repository so each caller picks its fallback', async () => {
    await expect(listCheckouts(await tempDir())).rejects.toThrow();
  });
});
