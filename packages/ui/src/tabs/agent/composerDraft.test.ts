import { describe, expect, it } from 'vitest';
import {
  type DraftStorage,
  newDraftKey,
  readDraft,
  readDraftImages,
  rememberDraftRepo,
  switchDraft,
  switchDraftImages,
  unsentDraftRepo,
  writeDraft,
  writeDraftImages,
} from './composerDraft.ts';

function mem(): DraftStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

describe('composer drafts', () => {
  it('keeps text per conversation and removes it when emptied (sent)', () => {
    const s = mem();
    writeDraft('a', 'hello', s);
    writeDraft('b', 'other', s);
    expect(readDraft('a', s)).toBe('hello');
    expect(readDraft('b', s)).toBe('other');
    writeDraft('a', '', s);
    expect(readDraft('a', s)).toBe('');
    expect(s.map.size).toBe(1);
  });

  it('ignores a missing key', () => {
    const s = mem();
    writeDraft(undefined, 'x', s);
    expect(s.map.size).toBe(0);
    expect(readDraft(undefined, s)).toBe('');
  });

  it('moves the text to a new key that has no draft of its own', () => {
    const s = mem();
    writeDraft('new:r1', 'task', s);
    expect(switchDraft('new:r1', 'new:r2', 'task', s)).toBe('task');
    expect(readDraft('new:r1', s)).toBe('');
    expect(readDraft('new:r2', s)).toBe('task');
  });

  it("shows the new key's own draft and keeps the old text under the old key", () => {
    const s = mem();
    writeDraft('new:r2', 'saved for r2', s);
    expect(switchDraft('new:r1', 'new:r2', 'typed in r1', s)).toBe('saved for r2');
    expect(readDraft('new:r1', s)).toBe('typed in r1');
  });
});

describe('draft images', () => {
  const im = (data: string) => ({ mimeType: 'image/png' as const, data });

  it('are kept per conversation until sent or removed', () => {
    writeDraftImages('i1', [im('a')]);
    expect(readDraftImages('i1')).toEqual([im('a')]);
    expect(readDraftImages('i2')).toEqual([]);
    writeDraftImages('i1', []);
    expect(readDraftImages('i1')).toEqual([]);
  });

  it('move along with the text to another project', () => {
    const s = mem();
    writeDraftImages('m1', [im('a')]);
    expect(switchDraftImages('m1', 'm2', s)).toEqual([im('a')]);
    expect(readDraftImages('m1')).toEqual([]);
    expect(readDraftImages('m2')).toEqual([im('a')]);
  });

  it('stay behind when the other project has a draft of its own', () => {
    const s = mem();
    writeDraft('s2', 'own', s);
    writeDraftImages('s1', [im('a')]);
    writeDraftImages('s2', [im('b')]);
    expect(switchDraftImages('s1', 's2', s)).toEqual([im('b')]);
    expect(readDraftImages('s1')).toEqual([im('a')]);
  });
});

describe('unsentDraftRepo', () => {
  it('is the picked project while text or images wait there', () => {
    const s = mem();
    rememberDraftRepo('r1', s);
    expect(unsentDraftRepo(s)).toBeNull();
    writeDraft(newDraftKey('r1'), 'hello', s);
    expect(unsentDraftRepo(s)).toBe('r1');
    writeDraft(newDraftKey('r1'), '', s);
    writeDraftImages(newDraftKey('r1'), [{ mimeType: 'image/png', data: 'a' }]);
    expect(unsentDraftRepo(s)).toBe('r1');
    writeDraftImages(newDraftKey('r1'), []);
    expect(unsentDraftRepo(s)).toBeNull();
  });
});
