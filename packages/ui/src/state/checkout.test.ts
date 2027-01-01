import type { RepoInfo } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { followPath, showIn, viewOf } from './checkout.ts';

const repo = (id: string, path: string, over: Partial<RepoInfo> = {}) =>
  ({ id, path, mainPath: path, kind: 'repo', isWorktree: false, ...over }) as RepoInfo;
const home = repo('main', '/code/app');
const wt = repo('wt', '/code/app.wt/fix', { isWorktree: true, mainPath: '/code/app' });

describe('followPath', () => {
  it('shows the repository itself for a chat in the main checkout, or with no chat open', () => {
    expect(followPath(null, home, '/code/app/')).toBeNull();
    expect(followPath({ path: wt.path, info: wt }, home, null)).toBeNull();
  });
  it('follows a chat into its own checkout and keeps what was already looked up', () => {
    expect(followPath(null, home, wt.path)).toEqual({ path: wt.path });
    const known = { path: wt.path, info: wt };
    expect(followPath(known, home, wt.path)).toBe(known);
    expect(followPath(known, home, '/code/app.wt/other')).toEqual({ path: '/code/app.wt/other' });
  });
  it('looks again for a checkout that was gone', () => {
    expect(followPath({ path: wt.path, gone: true }, home, wt.path)).toEqual({ path: wt.path });
  });
  it('stays put in a plain folder', () => {
    expect(followPath(null, repo('f', '/work', { kind: 'folder' }), '/work/a')).toBeNull();
  });
});

describe('showIn', () => {
  it('shows another checkout of the open repository without leaving it', () => {
    expect(showIn(home, wt, 'main')).toEqual({ checkout: { path: wt.path, info: wt, base: 'main' } });
    expect(showIn(wt, home)).toEqual({ checkout: { path: home.path, info: home } });
  });
  it('goes back to the repository itself', () => {
    expect(showIn(home, home)).toEqual({ checkout: null });
  });
  it('is not for another repository', () => {
    expect(showIn(home, repo('x', '/code/other'))).toBeNull();
    expect(showIn(null, wt)).toBeNull();
  });
});

describe('viewOf', () => {
  it('lets Preview show a nested repository without switching the chat workspace', () => {
    const folder = repo('outer', '/code', { kind: 'folder' });
    expect(viewOf(folder, null, home)).toEqual({ repo: home, pending: false });
    expect(viewOf(folder, null, null)).toEqual({ repo: folder, pending: false });
  });

  it('keeps the chat worktree lookup independent of a linked document', () => {
    const linked = repo('docs', '/docs');
    expect(viewOf(home, { path: wt.path }, linked)).toEqual({ repo: linked, pending: false });
    const checkout = { path: wt.path, info: wt };
    expect(viewOf(home, checkout, linked)).toEqual({ repo: linked, pending: false });
    expect(viewOf(home, checkout, null)).toEqual({ repo: wt, pending: false });
  });

  it('never passes the main checkout off as the one that is being looked up', () => {
    expect(viewOf(home, { path: wt.path }).pending).toBe(true);
    expect(viewOf(home, { path: wt.path, info: wt })).toEqual({ repo: wt, pending: false });
  });
  it('shows the repository when there is no other checkout, or it is gone', () => {
    expect(viewOf(home, null)).toEqual({ repo: home, pending: false });
    expect(viewOf(home, { path: wt.path, gone: true })).toEqual({ repo: home, pending: false });
  });
});
