import { expect, it } from 'vitest';
import { applyChange, matches, parseTodo } from './logic.ts';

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
