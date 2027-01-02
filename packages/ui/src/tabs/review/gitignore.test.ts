import { describe, expect, it } from 'vitest';
import { FakeApi } from '../../../test/support/fakeApi.ts';
import { ApiError } from '../../api/client.ts';
import { addIgnoreLine, withIgnoreLine } from './gitignore.ts';

describe('withIgnoreLine', () => {
  it('creates and appends', () => {
    expect(withIgnoreLine('', 'app/')).toBe('app/\n');
    expect(withIgnoreLine('dist', 'app/')).toBe('dist\napp/\n');
    expect(withIgnoreLine('dist\n', 'app/')).toBe('dist\napp/\n');
  });
  it('is a no-op when already listed in any spelling', () => {
    expect(withIgnoreLine('app\n', 'app/')).toBeNull();
    expect(withIgnoreLine('/app/\n', 'app/')).toBeNull();
  });
});

it('refuses unreadable or binary ignore files and guards both create and update', async () => {
  const api = new FakeApi();
  api.setState('open');
  const file = {
    path: '.gitignore',
    binary: false,
    encoding: 'utf8' as const,
    content: 'original',
    size: 8,
    mtimeMs: 19,
  };
  api
    .answer('fs.read', () => {
      throw new Error('unreadable');
    })
    .answer('fs.write', () => file);
  await expect(addIgnoreLine(api, 'r', 'app/')).rejects.toThrow('unreadable');
  api.answer('fs.read', () => ({ ...file, binary: true }));
  await expect(addIgnoreLine(api, 'r', 'app/')).rejects.toThrow();
  expect(api.callsOf('fs.write')).toBe(0);
  api.answer('fs.read', () => file);
  await addIgnoreLine(api, 'r', 'app/');
  expect(api.calls.at(-1)?.params).toMatchObject({ expectedMtimeMs: 19, content: 'original\napp/\n' });
  api.answer('fs.read', () => {
    throw new ApiError({ code: 'not_found', message: 'missing' });
  });
  await addIgnoreLine(api, 'r', 'app/');
  expect(api.calls.at(-1)?.params).toMatchObject({ expectedVersion: null, content: 'app/\n' });
});
