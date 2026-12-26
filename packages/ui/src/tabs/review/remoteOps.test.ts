import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ReviewBar } from './ReviewBar.tsx';
import { createRemoteOps, type RemoteOp } from './useGit.ts';

describe('fetch, pull and push', () => {
  it('runs one at a time per repository, and a later one waits instead of being dropped', async () => {
    const ops = createRemoteOps();
    let done = (_: string) => {};
    const pull = ops.run('r1', 'git.pull', () => new Promise<string>((r) => (done = r)));
    const again = vi.fn(async () => 'pushed');
    const push = ops.run('r1', 'git.push', again);
    await Promise.resolve();
    expect(again).not.toHaveBeenCalled();
    expect(ops.of('r1')).toBe('git.pull');
    expect(await ops.run('r2', 'git.fetch', async () => 'other')).toBe('other');
    done('ok');
    expect(await pull).toBe('ok');
    expect(await push).toBe('pushed');
    expect(ops.of('r1')).toBeUndefined();
  });

  it('is free again after a failure', async () => {
    const ops = createRemoteOps();
    await expect(ops.run('r1', 'git.push', () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(await ops.run('r1', 'git.fetch', async () => 'next')).toBe('next');
    expect(ops.of('r1')).toBeUndefined();
  });

  it.each([
    ['git.fetch', 'Fetching…'],
    ['git.pull', 'Pulling…'],
    ['git.push', 'Pushing…'],
  ] as Array<[RemoteOp, string]>)('%s says so on its own button', (remote, label) => {
    const noop = () => {};
    const html = renderToStaticMarkup(
      createElement(ReviewBar, {
        title: null,
        narrow: false,
        status: undefined,
        busy: true,
        remote,
        onFetch: noop,
        onPull: noop,
        onPush: noop,
        onCmd: noop,
      }),
    );
    expect(html).toContain(label);
    expect(html.match(/aria-busy="true"/g)).toHaveLength(1);
  });
});
