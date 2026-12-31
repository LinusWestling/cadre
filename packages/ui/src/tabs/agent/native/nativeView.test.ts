import { expect, it } from 'vitest';
import { nativeEntrance, nativeLayout } from './nativeView.ts';

it('moves back to chat after a toggle and skips restored, forced or interrupted switches', () => {
  expect(nativeEntrance('chat', 'chat', false)).toBe('translateY(-12px)');
  expect(nativeEntrance('terminal', 'terminal', false)).toBe('translateY(14px)');
  expect(nativeEntrance(null, 'chat', false)).toBeNull();
  expect(nativeEntrance('terminal', 'terminal', true)).toBeNull();
  expect(nativeEntrance('terminal', 'chat', false)).toBeNull();
});

it('forces the terminal when a native transcript breaks, and the chat on a device', () => {
  expect(nativeLayout('chat', true, true)).toBe('terminal');
  expect(nativeLayout('chat', true, false)).toBe('chat');
  expect(nativeLayout('terminal', true, false)).toBe('terminal');
  expect(nativeLayout('terminal', false, true)).toBe('chat');
});
