import { expect, it } from 'vitest';
import { scrollToEnd } from './useStickToBottom.ts';

it('remembers the clamped scroll position before the first scroll event so a quick upward gesture unpins', () => {
  let top = 0;
  const el = {
    scrollHeight: 900,
    get scrollTop() {
      return top;
    },
    set scrollTop(value) {
      top = Math.min(value, 500);
    },
  };
  const last = { current: 0 };
  scrollToEnd(el, last);
  el.scrollTop -= 120;
  expect(last.current).toBe(500);
  expect(el.scrollTop).toBeLessThan(last.current);
});
