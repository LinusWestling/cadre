import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { FakeApi } from '../../../test/support/fakeApi.ts';
import { pushToast } from './gitToast.tsx';
import { reviewWrites } from './reviewWrites.ts';
import { useGit } from './useGit.ts';

const api = new FakeApi();
vi.mock('../../state/app.tsx', () => ({ useApp: () => ({ api, repo: { id: 'r' } }) }));
vi.mock('../../domains/sessions/startAsk.ts', () => ({ useStartAsk: () => ({}) }));
vi.mock('./gitToast.tsx', () => ({ pushToast: vi.fn() }));

let run: ReturnType<typeof useGit>;
function Probe() {
  run = useGit();
  return null;
}
beforeEach(() => {
  vi.clearAllMocks();
  api.calls.length = 0;
  api.state = 'open';
  renderToStaticMarkup(createElement(Probe));
});

it.each(['git.checkout', 'git.pull'] as const)(
  'rejects %s during staging before sending the RPC',
  async (method) => {
    const pending = reviewWrites.stage('r', { action: 'stage' }, async () => undefined);
    const result = await run(method);
    await pending;
    expect(result).toBeUndefined();
    expect(api.calls).toEqual([]);
    expect(pushToast).toHaveBeenCalledWith(
      expect.objectContaining({ ok: false, title: 'Git operation in progress' }),
    );
  },
);

it.each(['git.stage', 'git.unstage'] as const)('names the paths confirmed by %s', async (method) => {
  api.answer(method, () => ({ ok: true, command: 'git', stdout: '', stderr: '', exitCode: 0 }));
  const verb = method === 'git.stage' ? 'Staged' : 'Unstaged';
  for (const [params, suffix] of [
    [{ paths: ['src/page.ts'] }, 'page.ts'],
    [{ paths: ['one', 'two'] }, '2 paths'],
    [{}, 'all changes'],
  ] as const) {
    await run(method, params, { toast: true });
    expect(pushToast).toHaveBeenLastCalledWith(
      expect.objectContaining({ ok: true, title: `${verb} ${suffix}` }),
    );
  }
});
