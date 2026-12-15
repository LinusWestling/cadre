import { describe, expect, it } from 'vitest';
import { afterExpiry, type Toast, toastMs } from './toast.ts';

describe('app toast', () => {
  it('an older toast running out does not take a newer one with the same text', () => {
    const first: Toast = {
      text: 'Asked Claude in a new chat',
      level: 'info',
      action: { label: 'Open chat', run() {} },
    };
    const second: Toast = { ...first, action: { label: 'Open chat', run() {} } };
    // The second answer replaced the first on screen; the first one's timer then fires.
    expect(afterExpiry(second, first)).toBe(second);
    expect(afterExpiry(second, second)).toBeNull();
    expect(afterExpiry(first, first)).toBeNull();
    expect(afterExpiry(null, first)).toBeNull();
  });

  it('stays longer for an error, for something to press and for a long text', () => {
    expect(toastMs({ text: 'Saved', level: 'info' })).toBe(4500);
    expect(toastMs({ text: 'Saved', level: 'info', action: { label: 'Open', run() {} } })).toBe(9000);
    expect(toastMs({ text: 'Failed', level: 'error' })).toBe(7000);
    expect(toastMs({ text: 'x'.repeat(200), level: 'info' })).toBe(12000);
    expect(toastMs({ text: 'x'.repeat(2000), level: 'error' })).toBe(15000);
  });
});
