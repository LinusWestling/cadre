import type { RepoTaskSnapshot } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TaskGroupButton } from './TaskNavigation.tsx';

const group = { repoId: 'shop', name: 'Shop', sessions: [], needs: 0 };
const task = { id: 't', title: 'Sign the lease', criteria: [], completed: false };
const active = [{ repoId: 'shop', task }] as unknown as RepoTaskSnapshot['active'];

it.each([false, true])('is active only while the repository has open tasks (rail: %s)', (rail) => {
  const html = (tasks: RepoTaskSnapshot['active']) =>
    renderToStaticMarkup(createElement(TaskGroupButton, { group, active: tasks, open: () => {}, rail }));
  expect(html(active)).toContain('sx-tasks-on');
  expect(html(active)).toContain('aria-label="Shop · 1 task"');
  expect(html([])).not.toContain('sx-tasks-on');
  expect(html([])).toContain('aria-label="Shop · Tasks"');
});
