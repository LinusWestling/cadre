import { describe, expect, it } from 'vitest';
import type { ScreenRow } from '../src/modules/agents/claude-native/gate.ts';
import { PagedAnswer, sidePanelOpen } from '../src/modules/agents/claude-native/sideQuestion.ts';

/** Reads `all` through a window of `size` rows that moves three rows per press, as Claude's panel does. */
function read(all: string[], size: number) {
  let top = 0;
  const page = () => all.slice(top, top + size);
  const answer = new PagedAnswer(page());
  for (let i = 0; i < 1000; i += 1) {
    top = Math.min(top + 3, all.length - size);
    if (!answer.add(page())) break;
  }
  return answer;
}

describe('a long /btw answer', () => {
  it('is put together from its pages', () => {
    for (const n of [7, 8, 9, 20, 61]) {
      const all = Array.from({ length: n }, (_, i) => `row ${i}`);
      const answer = read(all, 6);
      expect(answer.lines).toEqual(all);
      expect(answer.complete).toBe(true);
    }
  });

  it('keeps repeated rows, and what comes after a page of them', () => {
    const b = (n: number) => Array.from({ length: n }, () => 'B');
    expect(read(['A', ...b(7), 'C'], 6).lines).toEqual(['A', ...b(7), 'C']);
    expect(read([...b(9), 'Done'], 6).lines).toEqual([...b(9), 'Done']);
    // Proven by the rows that follow.
    const all = ['A', ...b(7), 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'];
    const answer = read(all, 6);
    expect(answer.lines).toEqual(all);
    expect(answer.complete).toBe(true);
  });

  it('says so when the end cannot be told', () => {
    expect(
      read(
        Array.from({ length: 30 }, () => 'same'),
        6,
      ).complete,
    ).toBe(false);
    expect(new PagedAnswer(['cut off']).complete).toBe(false);
  });
});

describe('is a side panel open', () => {
  const rows = (...text: string[]): ScreenRow[] => text.map((t) => ({ text: t, dim: [] }));
  const rule = '─'.repeat(20);

  it('also when the answer draws an input box', () => {
    const panel = [
      '  /btw show me',
      '',
      `    ${rule}`,
      '    ❯ example',
      `    ${rule}`,
      '',
      '  c to copy · esc to close',
    ];
    expect(sidePanelOpen(rows(...panel))).toBe(true);
  });

  it('not with the real input box on screen', () => {
    expect(sidePanelOpen(rows('  /btw show me', '', rule, '❯ ', rule, '  esc to close'))).toBe(false);
    expect(sidePanelOpen(rows('esc to close', '', rule, '❯ ', rule, '  auto mode on'))).toBe(false);
  });
});
