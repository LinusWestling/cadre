import { describe, expect, it } from 'vitest';
import { handoffClash } from './handoff.ts';

describe('handoffClash', () => {
  it('warns about a session that works here or goes on by itself, in a checkout and in a plain folder', () => {
    expect(handoffClash('running', 'Claude', false)).toContain('still working here: stop it or untick');
    expect(handoffClash('running', 'Claude', true)).toContain('still working here: stop it first');
    expect(handoffClash('login-needed', 'Claude', true)).toContain('goes on here after you log in');
  });

  it('says so when nothing else works here', () => {
    expect(handoffClash('waiting', 'Claude', false)).toBe('Claude is paused, so no clash');
    expect(handoffClash('idle', 'Claude', true)).toBe('Claude is idle, so no clash');
  });
});
