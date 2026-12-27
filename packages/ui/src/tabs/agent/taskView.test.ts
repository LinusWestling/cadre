import { expect, it } from 'vitest';
import { nativeEntrance, nativeLayout, taskViewFor } from './taskView.ts';

it('ignores a previous chat’s late close and reopen after switching pins', () => {
  const active = { current: 'a' };
  let inspected: string | null = null;
  const inspect = (id: string | null) => {
    inspected = id;
  };
  const a = taskViewFor('a', inspected, active, inspect);
  a.setExpanded(true);
  expect(inspected).toBe('a');
  active.current = 'b';
  inspect('b');
  const b = taskViewFor('b', inspected, active, inspect);
  a.setExpanded(false);
  a.setExpanded(true);
  expect(inspected).toBe('b');
  expect(b.expanded).toBe(true);
  b.setExpanded(false);
  expect(inspected).toBeNull();
});

it('moves back to chat after a toggle and skips restored, forced or interrupted switches', () => {
  expect(nativeEntrance('chat', 'chat', false)).toBe('translateY(-12px)');
  expect(nativeEntrance('terminal', 'terminal', false)).toBe('translateY(14px)');
  expect(nativeEntrance(null, 'chat', false)).toBeNull();
  expect(nativeEntrance('terminal', 'terminal', true)).toBeNull();
  expect(nativeEntrance('terminal', 'chat', false)).toBeNull();
});

it('shows pinned details over the forced terminal when a native transcript breaks', () => {
  expect(nativeLayout('chat', true, true, true)).toEqual({ view: 'terminal', taskDialog: true });
  expect(nativeLayout('chat', true, true, false)).toEqual({ view: 'terminal', taskDialog: false });
  expect(nativeLayout('chat', true, false, true)).toEqual({ view: 'chat', taskDialog: false });
  expect(nativeLayout('terminal', false, true, true)).toEqual({ view: 'chat', taskDialog: false });
});
