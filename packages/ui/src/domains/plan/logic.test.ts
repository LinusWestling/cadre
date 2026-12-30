import { expect, it } from 'vitest';
import { applyChange, matches, parseTodo, pollFrequency, promotionCheckout, queueDelete } from './logic.ts';

it('keeps literal issue references, languages and Unicode tags intact', () => {
  expect(parseTodo('Check C# #184 #Före #före and #beta', ['ios', 'Beta'])).toEqual({
    text: 'Check C# #184 and',
    tags: ['före', 'Beta', 'ios'],
  });
  expect(matches(['iOS'], 'ios')).toBe(true);
  expect(matches(['iOS'], 'io')).toBe(false);
});
it('ignores late row versions and handles batch removals', () => {
  expect(
    applyChange(
      [
        { id: '1', revision: 4 },
        { id: '2', revision: 2 },
      ],
      {
        upsert: [
          { id: '1', revision: 3 },
          { id: '3', revision: 1 },
        ],
        removed: ['2'],
      },
    ),
  ).toEqual([
    { id: '1', revision: 4 },
    { id: '3', revision: 1 },
  ]);
});

it('keeps distinct deletion requests in order without duplicate confirmations', () => {
  const item = {
    id: 'a',
    section: 'notes',
    revision: 4,
    repoId: 'repo',
    title: 'A',
    session: 'chat',
    policy: 3,
  } as const;
  const second = { ...item, id: 'b' };
  const queue = queueDelete([item], second);
  expect(queue).toEqual([item, second]);
  expect(queueDelete(queue, { ...item })).toBe(queue);
});
it('offers the main repository when a pending promotion lost its worktree', () => {
  const item = { checkout: 'linked', target: 'main' };
  expect(promotionCheckout(item, [{ id: 'elsewhere' }, { id: 'main' }], 'elsewhere')).toBe('main');
  expect(promotionCheckout(item, [{ id: 'linked' }, { id: 'main' }])).toBe('linked');
});

it('shows custom import frequencies without rounding', () => {
  expect([5, 60, 75, 120, 1440].map(pollFrequency)).toEqual([
    'every 5 minutes',
    'every hour',
    'every 75 minutes',
    'every 2 hours',
    'every day',
  ]);
});
