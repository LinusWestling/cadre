import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '../src/core/events.ts';
import { listSessions } from '../src/modules/hub/queries.ts';
import type { HubDeps } from '../src/modules/hub/service.ts';
import { FakeSessionRegistry } from './support/fakeSessions.ts';

describe('list_sessions checkout lookups', () => {
  it('resolves each repo and shared checkout once per call, and reads them again on the next', async () => {
    const sessions = new FakeSessionRegistry(new EventBus());
    const checkouts = ['/repo', '/wt/a', '/wt/a', '/wt/a', '/wt/b', '/wt/b', '/wt/detached', '/wt/detached'];
    for (const cwd of checkouts)
      await sessions.create({ repoId: 'repo', cwd, provider: 'codex', title: 'Test session' });

    let suffix = '';
    const mainPathOf = vi.fn(async () => '/repo');
    const branchOf = vi.fn(async (checkout: string) => {
      if (checkout === '/wt/detached') throw new Error('unreadable');
      return `${checkout.slice(4)}${suffix}`;
    });
    const deps = { sessions, worktrees: { mainPathOf, branchOf } } as unknown as HubDeps;
    const caller = sessions.list()[0];
    if (!caller) throw new Error('no session');
    const labels = async () => (await listSessions(deps, caller)).sessions.map((s) => s.worktree).sort();

    const expected = ['main checkout', 'a', 'a', 'a', 'b', 'b', '/wt/detached', '/wt/detached'].sort();
    expect(await labels()).toEqual(expected);
    expect(mainPathOf).toHaveBeenCalledTimes(1);
    expect(branchOf).toHaveBeenCalledTimes(3);

    suffix = '-renamed';
    expect(await labels()).toContain('a-renamed');
    expect(mainPathOf).toHaveBeenCalledTimes(2);
    expect(branchOf).toHaveBeenCalledTimes(6);
  });
});
