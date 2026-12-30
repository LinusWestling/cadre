import type { SessionTask } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  escapeTarget,
  InspectorDetail,
  InspectorList,
  type InspectorPin,
  type InspectorView,
  inspectorView,
  matchingPins,
  pinAt,
  pinKey,
  settleView,
  TaskInspector,
} from './TaskInspector.tsx';

vi.mock('../../../state/app.tsx', () => ({
  useApp: () => ({ toast: () => {}, repos: [], labelOf: (repo: { id: string }) => repo.id }),
  useAppOptional: () => null,
}));

vi.mock('../../../api/action.ts', () => ({
  useAction: () => [async () => undefined, false] as const,
}));

vi.mock('../../../domains/sessions/data.ts', () => ({
  useTaskArchive: () => ({ busy: false, archive: async () => true, restore: async () => true }),
  useDeleteArchivedTasks: () => [async () => true, false] as const,
}));

const task = (patch: Partial<SessionTask> = {}): SessionTask => ({
  id: 'task-1',
  title: 'Keep schedule access in sync',
  description: 'Show the same GitHub permission in Integrations and the schedule editor.',
  criteria: [
    { text: 'Enable access in Settings', met: true, evidence: 'Seen in Settings' },
    { text: 'Verify after reopening', met: false, evidence: '' },
  ],
  completed: false,
  revision: 3,
  sessionIds: [],
  ...patch,
});

const pin = (patch: Partial<InspectorPin> = {}): InspectorPin => ({
  repoId: 'repo-1',
  task: task(),
  chatId: 'chat-1',
  ...patch,
});

const other = pin({
  task: task({ id: 'task-2', title: 'Polish the task editor', criteria: [], revision: 1 }),
  chatId: undefined,
});

const noop = () => {};
const list = (props: Partial<Parameters<typeof InspectorList>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(InspectorList, {
      repoName: 'aieditor/app',
      pins: [pin(), other],
      query: '',
      onQuery: noop,
      onOpen: noop,
      onClose: noop,
      onBoard: noop,
      ...props,
    }),
  );

const detail = (props: Partial<Parameters<typeof InspectorDetail>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(InspectorDetail, {
      pin: pin(),
      repoName: 'aieditor/app',
      total: 2,
      pending: false,
      failed: false,
      onBack: noop,
      onClose: noop,
      onChat: noop,
      onBoard: noop,
      onArchive: noop,
      ...props,
    }),
  );

describe('inspector levels', () => {
  it('opens a task from the list and keeps the search for the way back', () => {
    const start: InspectorView = { level: 'list', query: 'sched' };
    const opened = inspectorView(start, { type: 'open', key: 'repo-1:task-1' });
    expect(opened).toEqual({ level: 'task', key: 'repo-1:task-1', query: 'sched' });
    expect(inspectorView(opened, { type: 'list' })).toEqual({
      level: 'list',
      key: 'repo-1:task-1',
      query: 'sched',
    });
  });

  it('sends Escape from an open task to the list and from the list to the chats', () => {
    expect(escapeTarget({ level: 'task', key: 'repo-1:task-1', query: '' })).toBe('list');
    expect(escapeTarget({ level: 'list', query: '' })).toBe('chats');
  });

  it('searches task names only, case-insensitively', () => {
    const pins = [pin(), other];
    expect(matchingPins(pins, '')).toEqual(pins);
    expect(matchingPins(pins, '  POLISH ')).toEqual([other]);
    expect(matchingPins(pins, 'settings')).toEqual([]);
  });

  it('reads the live pin behind an open task, whatever its revision', () => {
    const key = pinKey(pin());
    const edited = pin({ task: task({ revision: 9, title: 'Renamed' }) });
    expect(pinKey(edited)).toBe(key);
    expect(pinAt([edited], key)?.task.title).toBe('Renamed');
    expect(pinAt([], key)).toBeUndefined();
    expect(pinAt([pin()], undefined)).toBeUndefined();
  });
});

describe('inspector and live pins', () => {
  const open: InspectorView = { level: 'task', key: pinKey(pin()), query: '' };

  it('returns to the list when the open task leaves the pins', () => {
    expect(settleView(open, [other], true)).toEqual({ ...open, level: 'list' });
  });

  it('closes when the last task is archived after pins were seen', () => {
    expect(settleView(open, [], true)).toBe('close');
    expect(settleView({ level: 'list', query: '' }, [], true)).toBe('close');
  });

  it('stays put while a snapshot that has not loaded is still empty', () => {
    expect(settleView({ level: 'list', query: '' }, [], false)).toBeUndefined();
  });

  it('keeps the open task while other pins change', () => {
    expect(settleView(open, [pin(), other], true)).toBeUndefined();
    expect(settleView({ level: 'list', query: 'x' }, [pin()], true)).toBeUndefined();
  });
});

describe('inspector list', () => {
  it('lists the open tasks with their progress and a way back to the chats', () => {
    const html = list();
    expect(html).toContain('data-testid="inspector-chats"');
    expect(html).toContain('Tasks');
    expect(html).toContain('2 open');
    expect(html).toContain('aria-label="Find a task"');
    expect(html).toContain('Keep schedule access in sync');
    expect(html).toContain('Polish the task editor');
    expect(html).toContain('stroke-dasharray="0.5 1"');
    expect(html).toContain('1/2');
    expect(html).toContain('data-testid="inspector-board"');
  });

  it('shows only matching tasks and says when a search finds none', () => {
    expect(list({ query: 'polish' })).toContain('Polish the task editor');
    expect(list({ query: 'polish' })).not.toContain('Keep schedule access in sync');
    expect(list({ query: 'nothing here' })).toContain('No matching tasks');
  });

  it('offers no Board link and says so when the repository has no open task', () => {
    const html = list({ pins: [] });
    expect(html).toContain('No open tasks');
    expect(html).toContain('0 open');
    expect(html).not.toContain('data-testid="inspector-board"');
  });
});

describe('inspector detail', () => {
  it('shows progress, criteria and evidence, with Board and the linked chat', () => {
    const html = detail();
    expect(html).toContain('data-testid="inspector-tasks"');
    expect(html).toContain('All tasks');
    expect(html).toContain('aieditor/app · Task · 1 of 2 verified');
    expect(html).toContain('Keep schedule access in sync');
    expect(html).toContain('Show the same GitHub permission');
    expect(html).toContain('Criteria');
    expect(html).toContain('1 of 2');
    expect(html).toContain('Enable access in Settings');
    expect(html).toContain('Seen in Settings');
    expect(html).toContain('Verify after reopening');
    expect(html).toContain('data-testid="inspector-show-board"');
    expect(html).toContain('data-testid="inspector-open-chat"');
    expect(html).toContain('data-testid="inspector-back-chats"');
  });

  it('offers no chat for a task without a linked chat, and says when it has no criteria', () => {
    const html = detail({ pin: other });
    expect(html).not.toContain('data-testid="inspector-open-chat"');
    expect(html).toContain('No criteria added');
    expect(html).toContain('No criteria');
  });

  it('says it is archiving and offers nothing else meanwhile', () => {
    const html = detail({ pending: true });
    expect(html).toContain('role="status"');
    expect(html).toContain('Archiving…');
    expect(html).not.toContain('data-testid="inspector-archive"');
    expect(html).not.toContain('data-testid="inspector-retry"');
  });

  it('offers a retry after a failed archive and no second archive', () => {
    const html = detail({ failed: true });
    expect(html).toContain('role="alert"');
    expect(html).toContain('Could not confirm the archive.');
    expect(html).toContain('data-testid="inspector-retry"');
    expect(html).not.toContain('data-testid="inspector-archive"');
  });

  it('offers the archive itself when nothing is pending or failed', () => {
    const html = detail();
    expect(html).toContain('data-testid="inspector-archive"');
    expect(html).not.toContain('data-testid="inspector-retry"');
  });
});

describe('TaskInspector', () => {
  it('opens on the list, with no task detail and no archive state', () => {
    const html = renderToStaticMarkup(
      createElement(TaskInspector, {
        repoName: 'aieditor/app',
        pins: [pin(), other],
        onClose: noop,
        onChat: noop,
        onBoard: noop,
      }),
    );
    expect(html).toContain('data-testid="sidebar-task-inspector"');
    expect(html).toContain('Tasks');
    expect(html).toContain('Keep schedule access in sync');
    expect(html).not.toContain('data-testid="inspector-detail"');
    expect(html).not.toContain('data-testid="inspector-archive"');
  });
});
