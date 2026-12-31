import { expect, it } from 'vitest';
import { savedTab } from './app.tsx';

it('opens Agent for a saved tab that no longer exists', () => {
  expect(savedTab('plan')).toBe('agent');
  expect(savedTab(null)).toBe('agent');
  expect(savedTab('review')).toBe('review');
  expect(savedTab('preview')).toBe('preview');
});
