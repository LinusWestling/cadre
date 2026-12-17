import { describe, expect, it } from 'vitest';
import { listedRepos, repoLabel } from './repoLabel.ts';

const r = (path: string, name?: string) => ({ path, name: name ?? path.split('/').pop() });

describe('repoLabel', () => {
  it('is the folder name for an ordinary, unique repository', () => {
    expect(repoLabel(r('/dev/fitzap'), [r('/dev/fitzap'), r('/dev/watchLocker')])).toBe('fitzap');
  });
  it('adds the parent when the name is generic', () => {
    expect(repoLabel(r('/dev/proj/app'), [])).toBe('proj/app');
    expect(repoLabel(r('/dev/x/Web'), [])).toBe('x/Web');
  });
  it('adds the parent when another workspace has the same name', () => {
    const all = [r('/a/site'), r('/b/site'), r('/a/other')];
    expect(repoLabel(all[0] as never, all)).toBe('a/site');
    expect(repoLabel(all[1] as never, all)).toBe('b/site');
    expect(repoLabel(all[2] as never, all)).toBe('other');
  });
  it('falls back to the bare name when there is no parent, and tolerates a missing name', () => {
    expect(repoLabel(r('/app'), [])).toBe('app');
    expect(repoLabel({ path: '/dev/thing/' }, [])).toBe('thing');
  });
});

describe('listedRepos', () => {
  it('sorts by the name shown, whatever the case, folders and repositories together', () => {
    const all = [r('/dev/website'), r('/dev/proj/app'), r('/dev/GymApp'), r('/dev/aieditor')];
    expect(listedRepos(all).map((x) => repoLabel(x, all))).toEqual([
      'aieditor',
      'GymApp',
      'proj/app',
      'website',
    ]);
  });
  it('leaves out the removed ones', () => {
    expect(listedRepos([{ ...r('/dev/a'), hidden: true }, r('/dev/b')]).map((x) => x.name)).toEqual(['b']);
  });
});
