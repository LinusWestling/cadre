import { describe, expect, it } from 'vitest';
import { composerButton, sessionControlLock } from './composer.ts';

const session = {
  origin: 'user',
  provider: 'claude',
  state: 'idle',
} as const;

describe('composerButton', () => {
  it('shows Stop only while working with an empty box', () => {
    expect(composerButton(true, '', true)).toBe('stop');
    expect(composerButton(true, '   ', true)).toBe('stop');
    expect(composerButton(false, '', true)).toBe('send');
    expect(composerButton(true, '', false)).toBe('send');
  });

  it('brings Send back as soon as a reply is typed', () => {
    expect(composerButton(true, 'queue this', true)).toBe('send');
  });
});

describe('sessionControlLock', () => {
  it('keeps sub-session controls in place with the parent as the reason', () => {
    expect(sessionControlLock({ ...session, origin: 'subagent' })).toBe(
      'This sub-session is run by its parent',
    );
  });

  it.each([
    { ...session, state: 'error', statusLine: 'signed out' },
    { ...session, state: 'error', statusLine: 'stopped with an error' },
    { ...session, state: 'login-needed', statusLine: 'login needed' },
  ])('never locks a user session: $state ($statusLine) can still receive a message', (s) => {
    expect(sessionControlLock(s)).toBeUndefined();
  });

  it('leaves a live session editable', () => {
    expect(sessionControlLock(session)).toBeUndefined();
  });
});
