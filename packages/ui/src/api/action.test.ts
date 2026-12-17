import { describe, expect, it } from 'vitest';
import { attempt } from './action.ts';
import { PausedError } from './client.ts';

describe('attempt', () => {
  it('returns the value and shows nothing on success', async () => {
    const toasts: string[] = [];
    expect(
      await attempt(
        async () => 42,
        (t) => toasts.push(t),
      ),
    ).toEqual({ ok: true, value: 42 });
    expect(toasts).toEqual([]);
  });

  it('toasts the error message instead of throwing', async () => {
    const toasts: Array<[string, string]> = [];
    const r = await attempt(
      async () => {
        throw new Error('nope');
      },
      (t, l) => toasts.push([t, l]),
    );
    expect(r.ok).toBe(false);
    expect(toasts).toEqual([['nope', 'error']]);
  });

  it('says nothing about a call the app was put away for', async () => {
    const toasts: string[] = [];
    const r = await attempt(
      () => Promise.reject(new PausedError()),
      (t) => toasts.push(t),
    );
    expect(r.ok).toBe(false);
    expect(toasts).toEqual([]);
  });

  it('turns a non-Error rejection into an Error', async () => {
    const r = await attempt(
      () => Promise.reject('plain'),
      () => {},
    );
    expect(r).toMatchObject({ ok: false, error: { message: 'plain' } });
  });
});
