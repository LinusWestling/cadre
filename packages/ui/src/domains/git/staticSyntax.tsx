import type { DiffLine, GitDiffFile } from '@aieditor/shared';
import type { LanguageSupport } from '@codemirror/language';
import { highlightTree } from '@lezer/highlight';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { colours, useLanguage } from './languages.ts';

// These views create DOM spans for every token, unlike the virtualised editor.
const MAX_CHARS = 32_000;
const MAX_SPANS = 4_000;
const MAX_LINES = 800;

/** Keep line boundaries (including blank lines) even for a single multiline token. */
export function syntaxLines(
  source: string,
  language: LanguageSupport,
  renderCall?: (row: number, col: number, text: string) => ReactNode,
): ReactNode[][] | undefined {
  if (source.length > MAX_CHARS || source.split('\n', MAX_LINES + 1).length > MAX_LINES) return;
  // Bound synchronous parsing too, e.g. for deeply nested generated code.
  const parser = language.language.parser.startParse(source);
  const deadline = performance.now() + 16;
  let tree = parser.advance();
  while (!tree && performance.now() < deadline) tree = parser.advance();
  if (!tree) return;
  const rows: ReactNode[][] = [[]];
  let at = 0;
  let spans = 0;
  let lineStart = 0;
  let newline = source.indexOf('\n');
  function append(end: number, style?: string) {
    while (at < end) {
      const stop = newline < 0 || newline >= end ? end : newline;
      if (stop > at) {
        const part = source.slice(at, stop);
        const call =
          style === 'syn-function' ? renderCall?.(rows.length - 1, at - lineStart, part) : undefined;
        rows[rows.length - 1]?.push(
          call ??
            (style ? (
              <span key={at} className={style}>
                {part}
              </span>
            ) : (
              part
            )),
        );
      }
      at = stop;
      if (stop < end) {
        rows.push([]);
        at++;
        lineStart = at;
        newline = source.indexOf('\n', at);
      }
    }
  }
  highlightTree(tree, colours, (from, to, style) => {
    if (++spans > MAX_SPANS) return;
    append(from);
    append(to, style);
  });
  if (spans > MAX_SPANS) return;
  append(source.length);
  return rows;
}

/** Let streamed replies settle before colouring. Copy always uses the untouched source. */
export function CodeSnippet({ code, lang }: { code: string; lang?: string }) {
  const support = useLanguage(code.length <= MAX_CHARS ? (lang?.split(/\s/, 1)[0] ?? '') : '');
  const [settled, setSettled] = useState('');
  useEffect(() => {
    if (!support) return;
    const timer = setTimeout(() => setSettled(code), 140);
    return () => clearTimeout(timer);
  }, [code, support]);
  const rows = useMemo(
    () => (support && settled === code ? syntaxLines(code, support) : undefined),
    [code, settled, support],
  );
  return <code>{rows ? rows.flatMap((row, i) => (i ? ['\n', ...row] : row)) : code}</code>;
}

/** Each side is a separate fragment. Never feed removed lines to the new side's parser. */
export function diffSyntax(
  file: GitDiffFile,
  language: LanguageSupport,
  renderCall?: (line: DiffLine, col: number, text: string, side: 'old' | 'new') => ReactNode,
  previousLanguage?: LanguageSupport,
) {
  const sides = { old: new Map<DiffLine, ReactNode>(), new: new Map<DiffLine, ReactNode>() };
  function get(line: DiffLine, side: 'old' | 'new' = line.kind === 'del' ? 'old' : 'new') {
    return sides[side].get(line);
  }
  let remaining = MAX_CHARS;
  let lines = MAX_LINES;
  const deadline = performance.now() + 16;
  for (const hunk of file.hunks.slice(0, 60)) {
    if (hunk.lines.length > lines) break;
    lines -= hunk.lines.length;
    for (const version of ['old', 'new'] as const) {
      const side = hunk.lines.filter(
        (l) => l.kind !== 'meta' && l.kind !== (version === 'old' ? 'add' : 'del'),
      );
      if (!side.length) continue;
      for (const l of side) remaining -= l.text.length + 1;
      if (remaining < 0 || performance.now() >= deadline) return { get };
      const rows = syntaxLines(
        side.map((l) => l.text).join('\n'),
        version === 'old' ? (previousLanguage ?? language) : language,
        renderCall
          ? (row, col, text) => {
              const line = side[row];
              return line && renderCall(line, col, text, version);
            }
          : undefined,
      );
      if (rows)
        side.forEach((l, i) => {
          if (l.text) sides[version].set(l, rows[i]);
        });
    }
  }
  return { get };
}
