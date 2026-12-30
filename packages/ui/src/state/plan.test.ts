import { expect, it } from 'vitest';
import { requestBoard, takeBoardRequest } from './plan.ts';

it('keeps the most recent board destination until Plan becomes visible and takes it once', () => {
  requestBoard('one', 'old', null);
  requestBoard('two', 'new', null);
  expect(takeBoardRequest('two')).toEqual({ repoId: 'two', id: 'new', from: null });
  expect(takeBoardRequest('two')).toBeUndefined();
});
it('drops a stale destination when the repository has changed', () => {
  requestBoard('one', 'old', null);
  expect(takeBoardRequest('two')).toBeUndefined();
  expect(takeBoardRequest('one')).toBeUndefined();
});
