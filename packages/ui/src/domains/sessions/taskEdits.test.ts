import type { RepoTaskSnapshot, SessionTask } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { FakeApi, flush } from '../../../test/support/fakeApi.ts';
import { ApiError } from '../../api/client.ts';
import { change } from './task.ts';
import { TaskEdits } from './taskEdits.ts';

const first: SessionTask = {
  id: 't',
  title: 'Charts',
  criteria: ['a', 'b'].map((text) => ({ text, met: false, evidence: '' })),
  completed: false,
  revision: 1,
  sessionIds: [],
};
type Save = { revision: number; title: string; criteria: SessionTask['criteria']; completed: boolean };

/** A daemon that answers when told to. `list` is what the live list shows, which can lag behind. */
function rig() {
  const api = new FakeApi();
  api.state = 'open';
  let stored = first;
  let list = first;
  const waiting: Array<(fail?: Error) => void> = [];
  api.answer(
    'session.saveTask',
    (p) =>
      new Promise((resolve, reject) => {
        const { revision, title, criteria, completed } = p as Save;
        waiting.push((error) => {
          if (error) return reject(error);
          if (revision !== stored.revision)
            return reject(new ApiError({ code: 'conflict', message: 'changed' }));
          stored = { ...stored, title, criteria, completed, revision: revision + 1 };
          resolve(stored);
        });
      }),
  );
  const read = (): RepoTaskSnapshot => ({
    versions: {},
    archived: [],
    active: [{ repoId: 'r', task: list }],
  });
  const edits = new TaskEdits(api, {
    read,
    reload: async () => {
      list = stored;
    },
  });
  return {
    api,
    edits,
    view: () => edits.view(list),
    met: () =>
      edits
        .view(list)
        .criteria.map((c) => (c.met ? 'x' : '-'))
        .join(''),
    edit: (at: string, run: ReturnType<typeof change.title>, wait?: boolean) =>
      edits.edit('r', list, at, run, wait),
    answer: async (error?: Error) => {
      waiting.shift()?.(error);
      await flush();
    },
    elsewhere: (patch: Partial<SessionTask>) => {
      stored = { ...stored, ...patch, revision: stored.revision + 1 };
    },
    sync: () => {
      list = stored;
    },
    stored: () => stored,
  };
}

it('shows each edit at once and saves them in order, one request at a time', async () => {
  const r = rig();
  const done = [r.edit('a', change.tick(0, 'a', true)), r.edit('b', change.tick(1, 'b', true))];
  expect(r.met()).toBe('xx');
  expect(r.api.callsOf('session.saveTask')).toBe(1);
  await r.answer();
  // The live list still shows the first version: nothing flickers back.
  expect(r.met()).toBe('xx');
  expect(r.api.callsOf('session.saveTask')).toBe(2);
  await r.answer();
  expect(await Promise.all(done)).toEqual([true, true]);
  expect(r.met()).toBe('xx');
  expect(r.stored()).toMatchObject({ revision: 3, criteria: [{ met: true }, { met: true }] });
});

it('lets the last of several quick ticks win', async () => {
  const r = rig();
  for (const on of [true, false, true, false]) void r.edit('a', change.tick(0, 'a', on));
  expect(r.met()).toBe('--');
  await r.answer();
  await r.answer();
  expect(r.met()).toBe('--');
  expect(r.api.callsOf('session.saveTask')).toBe(2);
});

it('takes back only what could not be saved, and tries it again on request', async () => {
  const r = rig();
  const failed = r.edit('a', change.tick(0, 'a', true));
  const later = r.edit('b', change.tick(1, 'b', true));
  await r.answer(new Error('offline'));
  expect(await failed).toBe(false);
  expect(r.edits.failed('t', 'a')).toBe(true);
  expect(r.met()).toBe('-x');
  await r.answer();
  expect(await later).toBe(true);
  expect(r.edits.failed('t', 'b')).toBe(false);
  const again = r.edits.retry('r', r.view(), 'a');
  expect(r.edits.failed('t', 'a')).toBe(false);
  expect(r.met()).toBe('xx');
  await r.answer();
  expect(await again).toBe(true);
  expect(r.stored().criteria.every((c) => c.met)).toBe(true);
});

it('makes the edit on top of a change from another device', async () => {
  const r = rig();
  r.elsewhere({ title: 'Renamed elsewhere' });
  const saved = r.edit('a', change.tick(0, 'a', true));
  await r.answer();
  await r.answer();
  expect(await saved).toBe(true);
  expect(r.stored()).toMatchObject({ title: 'Renamed elsewhere', criteria: [{ met: true }, { met: false }] });
});

it('does not show finishing before it is saved', async () => {
  const r = rig();
  const finished = r.edit('finish', change.completed(true), true);
  expect(r.view().completed).toBe(false);
  expect(r.edits.waiting('t', 'finish')).toBe(true);
  await r.answer();
  expect(await finished).toBe(true);
  expect(r.view().completed).toBe(true);
  expect(r.edits.waiting('t', 'finish')).toBe(false);
});

it('hands over the version to remove only after every edit has landed', async () => {
  const r = rig();
  void r.edit('title', change.title('Maps'));
  let settled: SessionTask | undefined;
  void r.edits.settled('r', first).then((task) => (settled = task));
  await flush();
  expect(settled).toBeUndefined();
  await r.answer();
  await flush();
  expect(settled).toMatchObject({ title: 'Maps', revision: 2 });
});

it('gives way to the live list once that has moved on', async () => {
  const r = rig();
  void r.edit('title', change.title('Mine'));
  await r.answer();
  r.elsewhere({ title: 'Theirs' });
  r.sync();
  expect(r.view().title).toBe('Theirs');
});

it('undoes from the current version, however old the one it was offered on', async () => {
  const r = rig();
  const item = first.criteria[1]!;
  void r.edit('item', change.remove(1, 'b'));
  r.elsewhere({});
  r.sync();
  await r.answer(new Error('offline'));
  void r.edits.edit('r', first, 'undo', change.insert(1, item));
  expect(r.api.calls.at(-1)?.params).toMatchObject({ revision: 2 });
});
