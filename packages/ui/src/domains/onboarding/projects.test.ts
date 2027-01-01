import type { RecentRepo, RepoInfo } from '@aieditor/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  addBrowsedProject,
  duplicateProjectNames,
  inspectedProject,
  mergeProjects,
  openProjects,
  projectBranchLabel,
  selectProject,
} from './projects.ts';

const row = (name: string) => ({ name, path: `/${name}` });
const info = (name: string, branch: string | null = 'main'): RepoInfo => ({
  ...row(name),
  id: name,
  kind: 'repo',
  mainPath: `/${name}`,
  isWorktree: false,
  head: { branch, oid: null, upstream: null, ahead: 0, behind: 0 },
});
const recent = (name: string): RecentRepo => ({ ...row(name), id: name, lastOpenedAt: '' });
const open = (path: string) => Promise.resolve(info(path.slice(1)));

describe('first-run projects', () => {
  it('merges discovery and recent projects without changing existing row order', () => {
    const merged = mergeProjects(
      [row('known'), row('existing')],
      [{ ...row('existing'), path: '/existing/', branch: 'main', dirty: 2 }, row('new')],
    );
    expect(merged.map((project) => project.path)).toEqual(['/known', '/existing', '/new']);
    expect(projectBranchLabel(merged[1]!)).toBe('main · 2 changed');
    expect(projectBranchLabel(merged[0]!)).toBeUndefined();
  });

  it('adds a browsed folder at the top and selects it once even when picked again', () => {
    const first = addBrowsedProject([row('existing')], row('folder'));
    const picked = selectProject(['/existing'], first.path, false);
    const duplicate = addBrowsedProject(first.rows, { ...row('folder'), path: '/folder/' });
    expect(duplicate.rows).toEqual([row('folder'), row('existing')]);
    expect(selectProject(picked, duplicate.path, false)).toEqual(['/existing', '/folder']);
    expect(selectProject(picked, '/existing', true)).toEqual(['/folder']);
  });

  it('finds duplicate labels across known and browsed paths, including case variants', () => {
    const projects = [row('Notes'), { ...row('archived-notes'), name: 'notes' }, row('Atlas')];
    expect([...duplicateProjectNames(projects)]).toEqual(['notes']);
  });

  it('only labels an inspected project when Git returned a branch', () => {
    expect(projectBranchLabel(inspectedProject(info('repo', null)))).toBeUndefined();
    expect(projectBranchLabel(inspectedProject({ ...info('notes'), kind: 'folder' }))).toBeUndefined();
    expect(projectBranchLabel(inspectedProject(info('repo', 'release')))).toBe('release');
    const before = [{ ...row('notes'), branch: 'old', dirty: 2 }];
    const folder = inspectedProject({ ...info('notes'), kind: 'folder' });
    const browsed = addBrowsedProject(before, folder);
    expect(projectBranchLabel(mergeProjects(browsed.rows, before)[0]!)).toBeUndefined();
  });

  it('keeps the selection order and opens only failed projects on retry', async () => {
    const once = vi.fn(open).mockRejectedValueOnce(new Error('Permission denied'));
    const rpc = { open: once, forget: vi.fn() };
    const picked = selectProject(selectProject([], '/first', true), '/second', true);
    const partial = await openProjects(picked, new Map(), [], rpc);
    expect(partial.failures.get('/first')).toBe('Permission denied');
    expect(partial.active).toBeUndefined();
    expect(partial.opened.has('/second')).toBe(true);
    const retry = await openProjects(picked, partial.opened, [], rpc);
    expect(retry.active?.id).toBe('first');
    expect(retry.failures.size).toBe(0);
    expect(once.mock.calls.flat()).toEqual(['/first', '/second', '/first']);
  });

  it('keeps receipts over Back and forgets only deselected projects opened during setup', async () => {
    const rpc = { open: vi.fn(open), forget: vi.fn().mockResolvedValue(null) };
    const known = [recent('earlier')];
    const before = ['/earlier', '/keep', '/remove'];
    const first = await openProjects(before, new Map(), known, rpc);
    const returning = selectProject(selectProject(before, '/remove', true), '/earlier', true);
    const second = await openProjects(returning, first.opened, known, rpc);
    expect(second.active?.id).toBe('keep');
    expect(second.opened.size).toBe(1);
    expect(rpc.open.mock.calls.flat()).toEqual(before);
    expect(rpc.forget.mock.calls.flat()).toEqual(['remove']);
  });

  it('leaves a failed removal available for retry without reopening selected projects', async () => {
    const rpc = {
      open: vi.fn(open),
      forget: vi.fn().mockRejectedValueOnce(Error('Disconnected')).mockResolvedValue(null),
    };
    const first = await openProjects(['/keep', '/remove'], new Map(), [], rpc);
    const partial = await openProjects(['/keep'], first.opened, [], rpc);
    expect(partial.active).toBeUndefined();
    expect(partial.failures.get('/remove')).toBe('Disconnected');
    expect(partial.opened.has('/remove')).toBe(true);
    const last = await openProjects(['/keep'], partial.opened, [], rpc);
    expect(last.active?.id).toBe('keep');
    expect(rpc.open).toHaveBeenCalledTimes(2);
    expect(rpc.forget).toHaveBeenCalledTimes(2);
  });
});
