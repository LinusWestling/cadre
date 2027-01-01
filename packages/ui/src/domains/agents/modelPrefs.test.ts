import { expect, it } from 'vitest';
import { hiddenModels } from './modelPrefs.ts';

it('shows the saved default even when it was hidden in older local preferences', () => {
  expect([...hiddenModels('["base", "other"]', 'base')]).toEqual(['other']);
  expect([...hiddenModels('["base", "other"]', undefined)]).toEqual(['base', 'other']);
});
