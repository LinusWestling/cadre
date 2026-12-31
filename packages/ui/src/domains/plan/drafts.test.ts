import type { PlanNote } from '@aieditor/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { FakeApi } from '../../../test/support/fakeApi.ts';
import { ApiError } from '../../api/client.ts';
import { emptyNote, NoteDrafts } from './drafts.ts';

afterEach(() => {
  vi.useRealTimers();
});
function setup() {
  vi.useFakeTimers();
  const api = new FakeApi();
  api.state = 'open';
  api.answer('plan.saveNote', (p) => ({ ...emptyNote(p.id), ...p, revision: p.revision + 1 }));
  return { api, drafts: new NoteDrafts(api) };
}
it('acknowledges only the submitted revision and serializes the next edit', async () => {
  const { api, drafts } = setup();
  let finish!: (n: PlanNote) => void;
  const first = new Promise<PlanNote>((resolve) => {
    finish = resolve;
  });
  api.answer('plan.saveNote', (p) => (p.revision ? { ...emptyNote(p.id), ...p, revision: 2 } : first));
  const a = { ...emptyNote('a'), text: 'first' };
  drafts.edit(a);
  await vi.advanceTimersByTimeAsync(450);
  drafts.edit({ ...a, text: 'latest' });
  await vi.advanceTimersByTimeAsync(450);
  expect(api.calls).toHaveLength(1);
  expect(drafts.snapshot().get('a')?.status).toBe('pending');
  finish({ ...a, revision: 1 });
  await vi.advanceTimersByTimeAsync(1);
  expect(api.calls.at(-1)?.params).toMatchObject({ revision: 1, text: 'latest' });
  expect(drafts.snapshot().get('a')).toMatchObject({
    status: 'saved',
    note: { revision: 2, text: 'latest' },
  });
});
it('flushes continuous typing at two seconds and a second note independently on blur', async () => {
  const { api, drafts } = setup();
  for (let i = 0; i < 5; i++) {
    drafts.edit({ ...emptyNote('a'), text: String(i) });
    await vi.advanceTimersByTimeAsync(400);
  }
  expect(api.calls).toHaveLength(1);
  expect(api.calls[0]?.params).toMatchObject({ text: '4' });
  drafts.edit({ ...emptyNote('b'), text: 'different' });
  await drafts.flush('b');
  expect(api.calls).toHaveLength(2);
});
it('keeps failed drafts through edits until an explicit retry and drops them on revocation', async () => {
  const { api, drafts } = setup();
  api.answer('plan.saveNote', () => {
    throw new Error('offline');
  });
  drafts.edit({ ...emptyNote('a'), text: 'one' });
  expect(await drafts.flushAll()).toBe(false);
  drafts.edit({ ...emptyNote('a'), text: 'two' });
  await vi.advanceTimersByTimeAsync(500);
  expect(api.calls).toHaveLength(1);
  expect(drafts.snapshot().get('a')).toMatchObject({ status: 'failed', note: { text: 'two' } });
  api.answer('plan.saveNote', (p) => ({ ...emptyNote(p.id), ...p, revision: 1 }));
  expect(await drafts.flushAll(true)).toBe(true);
  drafts.clear();
  expect(drafts.snapshot().size).toBe(0);
});
it('reconciles an unacknowledged save and never overwrites a newer remote version', async () => {
  const { api, drafts } = setup();
  const n = { ...emptyNote('a'), text: 'mine', revision: 2 };
  api.answer('plan.saveNote', () => {
    throw Error('offline');
  });
  drafts.edit(n);
  await drafts.flush('a');
  api.answer('plan.readNote', () => ({ ...n, text: 'other', revision: 3 }));
  await drafts.reconnect();
  expect(drafts.snapshot().get('a')?.error).toBeInstanceOf(ApiError);
  expect(drafts.snapshot().get('a')?.note.text).toBe('mine');
  expect(api.calls).toHaveLength(2);
  drafts.clear();
});

it('uses the acknowledged snapshot revision for subsequent typing after reconnect', async () => {
  const { api, drafts } = setup();
  const sent = { ...emptyNote('a'), revision: 5, text: 'before' };
  api.answer('plan.saveNote', () => {
    throw Error('offline');
  });
  drafts.edit(sent);
  await drafts.flush('a');
  drafts.edit({ ...sent, text: 'newer', tags: ['latest'] });
  api.answer('plan.readNote', () => ({ ...sent, revision: 6 }));
  api.answer('plan.saveNote', (p) => ({ ...sent, ...p, revision: 7 }));
  await drafts.reconnect();
  await vi.advanceTimersByTimeAsync(1);
  expect(api.calls.at(-1)?.params).toEqual({
    id: 'a',
    text: 'newer',
    tags: ['latest'],
    revision: 6,
    repoId: null,
  });
  expect(drafts.snapshot().get('a')?.status).toBe('saved');
});

it('sends the repository link explicitly, so an unlinked draft unlinks', async () => {
  const { api, drafts } = setup();
  drafts.edit({ ...emptyNote('a'), text: 'x', repoId: 'repo' });
  await drafts.flush('a');
  expect(api.calls.at(-1)?.params).toMatchObject({ repoId: 'repo' });
  drafts.edit({ ...emptyNote('a'), revision: 1, text: 'x', repoId: null });
  await drafts.flush('a');
  expect(api.calls.at(-1)?.params).toMatchObject({ repoId: null });
});

it('does not call a draft reconciled when only the repository link changed remotely', async () => {
  const { api, drafts } = setup();
  const n = { ...emptyNote('a'), text: 'mine', revision: 2 };
  api.answer('plan.saveNote', () => {
    throw Error('offline');
  });
  drafts.edit(n);
  await drafts.flush('a');
  api.answer('plan.readNote', () => ({ ...n, revision: 3, repoId: 'repo' }));
  await drafts.reconnect();
  expect(drafts.snapshot().get('a')?.error).toBeInstanceOf(ApiError);
  expect(drafts.snapshot().get('a')?.note.repoId).toBeUndefined();
  drafts.clear();
});

it('keeps text and tags typed while saving a conflict copy', async () => {
  const { api, drafts } = setup();
  api.answer('plan.saveNote', () => {
    throw new ApiError({ code: 'conflict', message: 'changed' });
  });
  const copied = { ...emptyNote('a'), revision: 1, text: 'copy' };
  drafts.edit(copied);
  await drafts.flush('a');
  const newer = { ...copied, text: 'more', tags: ['important'] };
  drafts.edit(newer);
  expect(drafts.discardCopy(copied)).toBe(false);
  expect(drafts.snapshot().get('a')?.note).toBe(newer);
  expect(drafts.discardCopy(newer)).toBe(true);
  expect(drafts.snapshot().size).toBe(0);
});

it('keeps update restarts behind acknowledged saves or explicit discard', async () => {
  const { api, drafts } = setup();
  const restart = vi.fn();
  api.answer('plan.saveNote', () => {
    throw Error('offline');
  });
  drafts.edit({ ...emptyNote('a'), text: 'pending' });
  await drafts.whenSaved(restart);
  expect(restart).not.toHaveBeenCalled();
  await drafts.whenSaved(restart);
  expect(restart).not.toHaveBeenCalled();
  drafts.clear();
  await drafts.whenSaved(restart);
  expect(restart).toHaveBeenCalledTimes(1);
});
it('does not restart over new edits while another save finishes', async () => {
  const { drafts } = setup();
  const restart = vi.fn();
  drafts.edit(emptyNote('a'));
  const result = drafts.whenSaved(restart);
  drafts.edit(emptyNote('b'));
  await result;
  expect(restart).not.toHaveBeenCalled();
  await drafts.whenSaved(restart);
  expect(restart).toHaveBeenCalledOnce();
});

it('archives the revision a pending draft was saved at, and archives nothing when that save fails', async () => {
  const { api, drafts } = setup();
  api.answer('plan.archiveNote', (p) => ({ ...emptyNote(p.id), revision: p.revision, archivedAt: 1 }));
  const note = { ...emptyNote('a'), revision: 3, text: 'saved' };
  drafts.edit({ ...note, text: 'edited' });
  const archived = await drafts.archive('a', note);
  expect(api.calls.map((call) => call.method)).toEqual(['plan.saveNote', 'plan.archiveNote']);
  expect(api.calls.at(-1)?.params).toEqual({ id: 'a', revision: 4, archived: true });
  expect(archived?.archivedAt).toBe(1);

  api.answer('plan.saveNote', () => {
    throw new Error('offline');
  });
  drafts.edit({ ...note, text: 'again' });
  expect(await drafts.archive('a', note)).toBeUndefined();
  expect(api.callsOf('plan.archiveNote')).toBe(1);
  expect(drafts.snapshot().get('a')).toMatchObject({ status: 'failed', note: { text: 'again' } });
});

it('copies a full note on demand and prefers local edits, but never a stale saved snapshot', async () => {
  const { api, drafts } = setup();
  const note = { ...emptyNote('a'), text: 'Title\nPreview\nFull body' };
  api.answer('plan.readNote', () => ({ ...note, revision: 2 }));
  drafts.edit({ ...note, text: 'Local draft' });
  expect(drafts.textForCopy({ id: 'a', revision: 0 })).toBe('Local draft');
  expect(api.calls).toHaveLength(0);
  await drafts.flush('a');
  expect(await drafts.textForCopy({ id: 'a', revision: 2 })).toBe(note.text);
  expect(api.calls.at(-1)).toEqual({ method: 'plan.readNote', params: { id: 'a' } });
});

it('cancels archive when another edit arrives during save', async () => {
  const { api, drafts } = setup();
  const a = { ...emptyNote('a'), text: 'first' };
  drafts.edit(a);
  const pending = drafts.archive('a', a);
  drafts.edit({ ...a, text: 'latest', repoId: 'other' });
  expect(await pending).toBeUndefined();
  expect(api.callsOf('plan.archiveNote')).toBe(0);
  expect(drafts.snapshot().get('a')?.note.text).toBe('latest');
});

it('recognises its own save, so only revisions from another device are fetched', async () => {
  const { api, drafts } = setup();
  let finish!: (n: PlanNote) => void;
  api.answer('plan.saveNote', () => new Promise<PlanNote>((resolve) => (finish = resolve)));
  const n = { ...emptyNote('a'), text: 'mine', revision: 4 };
  expect(await drafts.wrote('a', 5)).toBe(false);
  drafts.edit(n);
  void drafts.flush('a');
  // The daemon announces revision 5 before it answers the save.
  const own = drafts.wrote('a', 5);
  finish({ ...n, revision: 5 });
  expect(await own).toBe(true);
  expect(await drafts.wrote('a', 6)).toBe(false);
});

it('fetches the other version when a save loses to another device', async () => {
  const { api, drafts } = setup();
  api.answer('plan.saveNote', () => {
    throw new ApiError({ code: 'conflict', message: 'changed' });
  });
  drafts.edit({ ...emptyNote('a'), text: 'mine', revision: 4 });
  void drafts.flush('a');
  expect(await drafts.wrote('a', 5)).toBe(false);
});
