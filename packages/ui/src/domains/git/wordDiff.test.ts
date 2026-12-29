import type { DiffLine, GitDiffFile } from '@aieditor/shared';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DiffView, pairLines } from './DiffView.tsx';
import { markWords } from './markWords.tsx';
import { hunkRange, MAX_CELLS, wordDiff, wordMarks } from './wordDiff.ts';

const del = (text: string): DiffLine => ({ kind: 'del', text, oldNo: 12 });
const add = (text: string): DiffLine => ({ kind: 'add', text, newNo: 12 });
const hunk = (lines: DiffLine[], extra = {}) => ({
  id: 'h',
  header: '@@ -12,6 +12,9 @@ function seat() {',
  oldStart: 12,
  oldLines: 6,
  newStart: 12,
  newLines: 9,
  lines,
  ...extra,
});
const Call = ({ text }: { text: string }) => createElement('i', null, text);
const picked = (text: string, ranges: [number, number][] = []) => ranges.map(([a, b]) => text.slice(a, b));

it('marks only the changed words, joined across spaces', () => {
  const [a, b] = ['const seats = 4;', 'const seats = guests.length;'];
  const found = wordDiff(a, b);
  expect(picked(a, found?.[0])).toEqual(['4']);
  expect(picked(b, found?.[1])).toEqual(['guests.length']);
});

it('leaves unrelated, identical, oversized and over-budget pairs unmarked', () => {
  expect(wordDiff('return total;', 'import fs from "node:fs";')).toBeNull();
  expect(wordDiff('same', 'same')).toBeNull();
  expect(wordDiff(`${'x'.repeat(2001)} a`, `${'x'.repeat(2001)} b`)).toBeNull();
  expect(wordDiff('a '.repeat(150), 'b '.repeat(150))).toBeNull();
  expect(wordDiff('const a = 1', 'const a = 2', { cells: 1 })).toBeNull();
  const line = `${'word '.repeat(90)}`;
  const lines = [...Array(100)]
    .map(() => del(`${line}old`))
    .concat([...Array(100)].map(() => add(`${line}new`)));
  const marked = wordMarks([hunk(lines)], pairLines).size / 2;
  expect(marked).toBeGreaterThan(0);
  expect(marked).toBeLessThanOrEqual(MAX_CELLS / (181 * 181));
});

it('pairs replacements across a missing-newline note, never pure additions', () => {
  const lines: DiffLine[] = [
    del('let a = 1'),
    { kind: 'meta', text: '\\ No newline at end of file' },
    add('let a = 2'),
    add('let b = 3'),
  ];
  expect([...wordMarks([hunk(lines)], pairLines).keys()]).toEqual([lines[0], lines[2]]);
});

it('marks across coloured spans and keeps the text; a clickable call is marked whole', () => {
  const call = createElement(Call, { key: 'c', text: 'seat' });
  const code: ReactNode = [
    createElement('span', { key: 0, className: 'syn-keyword' }, 'const'),
    ' a = ',
    call,
    '();',
  ];
  expect(
    renderToStaticMarkup(
      markWords(code, [
        [2, 7],
        [11, 12],
      ]),
    ),
  ).toBe('<span class="syn-keyword">co<mark>nst</mark></span><mark> a</mark> = <mark><i>seat</i></mark>();');
});

it('names hunk ranges in plain English', () => {
  expect(hunkRange(hunk([]))).toEqual({ where: 'Lines 12–20', context: 'function seat()' });
  expect(hunkRange(hunk([], { newLines: 1, header: '' }))).toEqual({ where: 'Line 12', context: '' });
  expect(hunkRange(hunk([], { newLines: 0 })).where).toBe('Removed at line 12');
});

it('adds reading aids in both layouts only for the review tab', () => {
  const file: GitDiffFile = {
    path: 'notes',
    status: 'modified',
    binary: false,
    additions: 1,
    deletions: 1,
    hunks: [hunk([del('seats = 4'), add('seats = 5')])],
  };
  for (const layout of ['split', 'uni'] as const) {
    const props = { file, layout, mode: 'unstaged' as const, handlers: {} };
    const html = renderToStaticMarkup(createElement(DiffView, { ...props, review: true }));
    expect(html).toContain('<b>Lines 12–20</b> function seat()');
    expect(html).toContain('title="@@ -12,6 +12,9 @@ function seat() {"');
    expect(html.match(/<mark>/g)).toHaveLength(2);
    expect(html).toContain('Stage hunk');
    expect(html).not.toContain('Loading definitions');
    const pending = renderToStaticMarkup(createElement(DiffView, { ...props, loadingDefinitions: true }));
    expect(pending).toContain('role="status">Loading definitions…');
    expect(pending).toContain('Stage hunk');
    const plain = renderToStaticMarkup(createElement(DiffView, props));
    expect(plain).not.toContain('<mark>');
    expect(plain).toContain('@@ −12,6 +12,9 @@');
  }
});
