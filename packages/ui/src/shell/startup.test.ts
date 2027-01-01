import { expect, it } from 'vitest';
import { CONNECTION_NOTICE_MS, connectionNotice, startupView } from './startup.ts';

it('waits for the handshake and settings before starting onboarding', () => {
  expect(startupView(undefined, 'connecting', undefined, false, true, false)).toBe('background');
  expect(startupView(undefined, 'open', undefined, false, true, false)).toBe('background');
  expect(startupView(undefined, 'open', false, false, false, false)).toBe('first-run');
});

it('waits for repository restoration before sending an existing user to the workspace', () => {
  expect(startupView(undefined, 'open', true, false, true, false)).toBe('background');
  expect(startupView(undefined, 'open', true, false, false, false)).toBe('workspace');
  expect(startupView(false, 'open', undefined, false, false, false)).toBe('started');
});

it('shows startup recovery after two seconds, or immediately after a real offline or unauthorized start', () => {
  expect(CONNECTION_NOTICE_MS).toBe(2000);
  expect(connectionNotice('connecting', false, false)).toBe(false);
  expect(connectionNotice('connecting', false, true)).toBe(true);
  for (const conn of ['offline', 'unauthorized'] as const) {
    expect(startupView(undefined, conn, undefined, false, true, connectionNotice(conn, false, false))).toBe(
      'connection',
    );
  }
});

it('keeps the active onboarding step during a short reconnect', () => {
  expect(connectionNotice('offline', true, false)).toBe(false);
  expect(connectionNotice('connecting', true, false)).toBe(false);
  expect(connectionNotice('open', true, true)).toBe(false);
  expect(startupView(true, 'connecting', undefined, false, true, false)).toBe('started');
});

it('shows recovery when initial settings fail over an open connection', () => {
  expect(connectionNotice('open', false, false, true)).toBe(false);
  const notice = connectionNotice('open', false, true, true);
  expect(startupView(undefined, 'open', undefined, false, false, notice)).toBe('connection');
  const recovered = connectionNotice('open', false, true, false);
  expect(startupView(undefined, 'open', false, false, false, recovered)).toBe('first-run');
});
