import { expect, it } from 'vitest';
import { activityLabel, documentChange, initialPage, pageLabel } from './frameStatus.ts';
import { cardTrigger, liveShortcut, previewServer } from './workspace.ts';

it('separates the HTTP response, slow document load, ready state and subsequent navigation', () => {
  const start = initialPage(100);
  expect(pageLabel(start, 0)).toContain('Connecting');
  const loading = documentChange(start, { phase: 'loading', status: 200, path: '/cart' }, 200);
  expect(pageLabel(loading, 2)).toContain('Loading page');
  expect(pageLabel(loading, 12)).toContain('12s');
  const ready = documentChange(loading, { phase: 'ready' }, 300);
  expect(pageLabel(ready, 15)).toBe('Ready');
  const warning = documentChange(ready, { phase: 'runtime' }, 400);
  expect(pageLabel(warning, 15)).toContain('error');
  expect(documentChange(warning, { phase: 'connecting', path: '/' }, 500)).toEqual({
    ...initialPage(500),
    path: '/',
  });
});
it('does not replace a failed HTTP response or cancellation with a late load', () => {
  const page = documentChange(initialPage(0), { phase: 'failed', status: 503 }, 100);
  expect(pageLabel(documentChange(page, { phase: 'ready' }, 300), 0)).toContain('503');
  expect(documentChange({ ...page, phase: 'cancelled' }, { phase: 'ready' }, 400).phase).toBe('cancelled');
  expect(activityLabel({ action: 'wait', index: 2, total: 5 })).toBe('Waiting for element · Step 2 of 5');
});
it('opens only the server identified for the agent when two are available', () => {
  const states = ['other', 'mine'].map((configId) => ({
    repoId: 'repo',
    configId,
    status: 'running' as const,
  }));
  const activity = {
    provider: 'codex' as const,
    requestId: 'one',
    phase: 'acting' as const,
    sessionId: 'chat',
    repoId: 'repo',
    configs: ['mine'],
  };
  const finished = { ...activity, phase: 'finished' as const };
  expect(cardTrigger(finished, 'new')).toBe('launch');
  expect(cardTrigger(activity, 'old')).toBe('request');
  expect(previewServer(states, activity)).toBe(states[1]);
  expect(previewServer(states.slice(0, 1), activity)).toBeUndefined();
});

it('clears the live shortcut on stop, crash, disconnect and checkout switch', () => {
  const server = { repoId: 'repo', configId: 'dev', status: 'running' as const };
  expect(liveShortcut(undefined, 'repo')).toBe(false);
  expect(liveShortcut(server, 'repo')).toBe(true);
  for (const status of ['stopped', 'starting', 'crashed'] as const)
    expect(liveShortcut({ ...server, status }, 'repo')).toBe(false);
  expect(liveShortcut(server, undefined)).toBe(false);
  expect(liveShortcut(server, 'other')).toBe(false);
});
