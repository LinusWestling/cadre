import { APP_NAME } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { deferred } from '../../../test/support/deferred.ts';
import {
  clearDraft,
  clearSentDraft,
  type DraftStorage,
  firstQuestionDraftKey,
  imageError,
  newDraftKey,
  prepareFirstQuestion,
  prepareImages,
  prepareIntegrationDraft,
  preparingImages,
  readDraft,
  readDraftImages,
  recoverDraft,
  rememberDraftRepo,
  switchDraft,
  unsentDraftRepo,
  watchDraftImages,
  watchDraftRecovery,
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
    expect(switchDraft('new:r1', 'new:r2', 'task', s)).toMatchObject({ text: 'task', moved: true });
    expect(readDraft('new:r1', s)).toBe('');
    expect(readDraft('new:r2', s)).toBe('task');
  });

  it("shows the new key's own draft and keeps the old text under the old key", () => {
    const s = mem();
    writeDraft('new:r2', 'saved for r2', s);
    expect(switchDraft('new:r1', 'new:r2', 'typed in r1', s)).toMatchObject({
      text: 'saved for r2',
      moved: false,
    });
    expect(readDraft('new:r1', s)).toBe('typed in r1');
  });
});

describe('first-run question', () => {
  it('keeps existing composer text', () => {
    const s = mem();
    const key = newDraftKey('first');
    writeDraft(key, 'My own question', s);
    prepareFirstQuestion('first', s);
    expect(readDraft(key, s)).toBe('My own question');
    expect(firstQuestionDraftKey(s)).toBeUndefined();
  });

  it.each(['clear', 'send'])(
    'keeps the first question across project picks and stays gone after %s',
    (action) => {
      const s = mem();
      const from = newDraftKey('first');
      const to = newDraftKey('second');
      prepareFirstQuestion('first', s);
      const key = firstQuestionDraftKey(s);
      expect(key).toBeDefined();
      if (!key) throw Error('Missing first question draft');
      const question = readDraft(key, s);
      expect(question).toBe(`What tools and functionality does ${APP_NAME} have that's good for me to know?`);
      writeDraft(to, 'Another draft', s);
      rememberDraftRepo('second', s);
      expect(unsentDraftRepo(s)).toBe('second');
      expect(firstQuestionDraftKey(s)).toBe(key);
      expect(readDraft(from, s)).toBe('');
      expect(readDraft(to, s)).toBe('Another draft');
      if (action === 'send') expect(clearSentDraft(key, question, s)).toBe(true);
      else clearDraft(key, s);
      expect(firstQuestionDraftKey(s)).toBeUndefined();
    },
  );
});

describe('recovering a failed send', () => {
  it('merges with the replacement composer before its newer text reaches storage', () => {
    const s = mem();
    writeDraft('chat', 'last saved', s);
    const leave = watchDraftRecovery(
      'chat',
      () => '',
      () => {},
    );
    let shown = 'typing after reopening';
    const leaveReplacement = watchDraftRecovery(
      'chat',
      () => shown,
      (next) => (shown = next),
    );
    leave();
    try {
      expect(recoverDraft('chat', 'failed message', s)).toBeUndefined();
      expect(shown).toBe('typing after reopening\nfailed message');
      expect(readDraft('chat', s)).toBe(shown);
    } finally {
      leaveReplacement();
    }
  });

  it('keeps new typing when the tab hides and its storage write fails', () => {
    const s = mem();
    const key = 'hidden-chat';
    writeDraft(key, 'old', s);
    const blocked = {
      ...s,
      setItem: () => {
        throw new Error('quota exceeded');
      },
    };
    writeDraft(key, 'second', blocked);
    expect(recoverDraft(key, 'first', blocked)).toBe('second\nfirst');
    expect(readDraft(key, blocked)).toBe('second\nfirst');
    writeDraft(key, 'saved again', s);
    expect(readDraft(key, s)).toBe('saved again');
    clearDraft(key, null);
    expect(readDraft(key, s)).toBe('');
    clearDraft(key, s);
    expect(readDraft(key, s)).toBe('');
  });

  it('restores text to storage while the composer is away', () => {
    const s = mem();
    writeDraft('chat', 'newer draft', s);
    expect(recoverDraft('chat', 'failed message', s)).toBe('newer draft\nfailed message');
    expect(readDraft('chat', s)).toBe('newer draft\nfailed message');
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
    expect(switchDraft('m1', 'm2', 'task', s)).toEqual({ text: 'task', images: [im('a')], moved: true });
    expect(readDraftImages('m1')).toEqual([]);
    expect(readDraftImages('m2')).toEqual([im('a')]);
  });

  it('stay behind when the other project has a draft of its own', () => {
    const s = mem();
    writeDraft('s2', 'own', s);
    writeDraftImages('s1', [im('a')]);
    writeDraftImages('s2', [im('b')]);
    expect(switchDraft('s1', 's2', 'task', s)).toEqual({ text: 'own', images: [im('b')], moved: false });
    expect(readDraftImages('s1')).toEqual([im('a')]);
  });

  it('are never mixed with a draft that is images only', () => {
    const s = mem();
    writeDraftImages('x1', [im('a'), im('b')]);
    writeDraftImages('x2', [im('c')]);
    expect(switchDraft('x1', 'x2', 'task', s)).toEqual({ text: '', images: [im('c')], moved: false });
    expect(readDraftImages('x1')).toEqual([im('a'), im('b')]);
    expect(readDraft('x1', s)).toBe('task');
  });
});

describe('clearDraft', () => {
  it('forgets the text and the images of a deleted session', () => {
    const s = mem();
    writeDraft('gone', 'hello', s);
    writeDraftImages('gone', [{ mimeType: 'image/png', data: 'a' }]);
    clearDraft('gone', s);
    expect(s.map.size).toBe(0);
    expect(readDraftImages('gone')).toEqual([]);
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

describe('watchDraftImages', () => {
  it('tells a composer about images another one stored, until it stops listening', () => {
    let told = 0;
    const off = watchDraftImages(() => told++);
    const img = { mimeType: 'image/png' as const, data: 'x' };
    writeDraftImages('seen', [img]);
    expect(told).toBe(1);
    expect(readDraftImages('seen')).toBe(readDraftImages('seen'));
    expect(readDraftImages('none')).toBe(readDraftImages('none'));
    off();
    writeDraftImages('seen', []);
    expect(told).toBe(1);
  });
});

describe('a kept draft that went out', () => {
  it('is cleared, but a newer draft a replacement composer saved under the same key stays', () => {
    const s = mem();
    writeDraft('new:r1', 'draft A', s);
    expect(clearSentDraft('new:r1', 'draft A', s)).toBe(true);
    expect(readDraft('new:r1', s)).toBe('');
    writeDraft('new:r1', 'draft A', s);
    writeDraft('new:r1', 'draft B', s);
    expect(clearSentDraft('new:r1', 'draft A', s)).toBe(false);
    expect(readDraft('new:r1', s)).toBe('draft B');
  });
});

it('opens setup drafts independently and keeps unsent edits across another setup or task draft', () => {
  const s = mem();
  const ordinary = newDraftKey('repo');
  writeDraft(ordinary, 'Develop my feature', s);
  const generic = prepareIntegrationDraft(undefined, 'Connect a service', s);
  writeDraft(generic, 'My edited request', s);
  const service = prepareIntegrationDraft('Linear', 'Connect Linear', s);
  expect(readDraft(service, s)).toBe('Connect Linear');
  expect(prepareIntegrationDraft(undefined, 'A newer template', s)).toBe(generic);
  expect(readDraft(generic, s)).toBe('My edited request');
  expect(readDraft(ordinary, s)).toBe('Develop my feature');
  expect(clearSentDraft(service, 'Connect Linear', s)).toBe(true);
  expect(readDraft(generic, s)).toBe('My edited request');
  expect(readDraft(ordinary, s)).toBe('Develop my feature');
});

it('keeps an integration setup separate when another draft opens before its send settles', () => {
  const s = mem();
  const task = newDraftKey('repo');
  writeDraft(task, 'Task', s);
  const setup = prepareIntegrationDraft('Linear', 'Connect Linear', s);
  writeDraft('automation:one', 'Scheduled', s);
  writeDraft(setup, 'Edited setup', s);
  expect(clearSentDraft(setup, 'Connect Linear', s)).toBe(false);
  expect(clearSentDraft(setup, 'Edited setup', s)).toBe(true);
  expect(readDraft(task, s)).toBe('Task');
  expect(readDraft('automation:one', s)).toBe('Scheduled');
});

it('reads an older draft with the lines the composer shows, so caret offsets match', () => {
  const s = { getItem: () => 'a\u2028\nbc', setItem() {}, removeItem() {} };
  expect(readDraft('older', s)).toBe('a\nbc');
});

it('holds every image read through a draft move and ignores a late result after discard', async () => {
  const s = mem();
  const a = deferred<{ mimeType: 'image/png'; data: string }>();
  const b = deferred<{ mimeType: 'image/png'; data: string }>();
  const first = prepareImages('moving', [a.promise]);
  const second = prepareImages('moving', [b.promise]);
  expect(preparingImages('moving')).toBe(2);
  expect(switchDraft('moving', 'destination', 'caption', s).moved).toBe(true);
  expect(preparingImages('moving')).toBe(0);
  expect(switchDraft('other', 'destination', 'other', s).moved).toBe(false);
  a.resolve({ mimeType: 'image/png', data: 'a' });
  await first;
  expect(preparingImages('destination')).toBe(1);
  expect(readDraftImages('destination')).toHaveLength(1);
  clearDraft('destination', s);
  b.resolve({ mimeType: 'image/png', data: 'b' });
  await second;
  expect(preparingImages('destination')).toBe(0);
  expect(readDraftImages('destination')).toHaveLength(0);
});

it('unblocks a failed read and reports it on its own draft', async () => {
  await prepareImages('failed', [Promise.reject(new Error('decode'))]);
  expect(preparingImages('failed')).toBe(0);
  expect(imageError('failed')).toContain('could not be read');
  clearDraft('failed');
  expect(imageError('failed')).toBe('');
});
