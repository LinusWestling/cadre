import { describe, expect, it } from 'vitest';
import { createWindowRecovery } from './windowRecovery.ts';

describe('createWindowRecovery', () => {
  it('loads the UI again when its process is killed or crashes', () => {
    const recover = createWindowRecovery(() => 0);
    expect(recover('killed')).toBe('reload');
    expect(recover('crashed')).toBe('reload');
  });

  it('leaves a process that ended normally alone', () => {
    expect(createWindowRecovery(() => 0)('clean-exit')).toBe('ignore');
  });

  it('gives up when it keeps ending, and tries again a minute later', () => {
    let now = 0;
    const recover = createWindowRecovery(() => now);
    for (let i = 0; i < 3; i++) expect(recover('crashed')).toBe('reload');
    expect(recover('crashed')).toBe('give-up');
    now = 60_000;
    expect(recover('crashed')).toBe('reload');
  });
});
