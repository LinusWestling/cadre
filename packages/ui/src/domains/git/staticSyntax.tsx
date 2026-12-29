import type { DiffLine, GitDiffFile } from '@aieditor/shared';
import { type LanguageSupport, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { colours, useLanguage } from './languages.ts';

// These views create DOM spans for every token, unlike the virtualised editor.
const MAX_CHARS = 32_000;
const MAX_SPANS = 4_000;
const MAX_LINES = 800;
const names = tagHighlighter([{ tag: tags.variableName, class: 'identifier' }]);

/** Keep line boundaries (including blank lines) even for a single multiline token. */
export function syntaxLines(
  source: string,
  language: LanguageSupport,
  renderCall?: (row: number, col: number, text: string) => ReactNode,
  parsed?: { state: EditorState; start: number },
): ReactNode[][] | undefined {
  if (source.length > MAX_CHARS || source.split('\n', MAX_LINES + 1).length > MAX_LINES) return;
  // Bound synchronous parsing too, e.g. for deeply nested generated code.
  let tree = parsed && syntaxTree(parsed.state);
  if (!tree) {
    const parser = language.language.parser.startParse(source);
    const deadline = performance.now() + 16;
    tree = parser.advance() ?? undefined;
    while (!tree && performance.now() < deadline) tree = parser.advance() ?? undefined;
    if (!tree) return;
  }
  const offset = parsed?.start ?? 0;
  const references = !!renderCall && (!!parsed || tree.topNode.name === 'Document');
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
          style === 'syn-function' || (references && (style === 'identifier' || style === 'syn-type'))
            ? renderCall?.(rows.length - 1, at - lineStart, part)
            : undefined;
        rows[rows.length - 1]?.push(
          call ??
            (style && style !== 'identifier' ? (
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
  highlightTree(
    tree,
    references ? [colours, names] : colours,
    (from, to, style) => {
      if (++spans > MAX_SPANS) return;
      append(from - offset);
      append(to - offset, style.replace(' identifier', ''));
    },
    offset,
    offset + source.length,
  );
  if (spans > MAX_SPANS) return;
  append(source.length);
  return rows;
}

/** Let streamed replies settle before colouring. Copy always uses the untouched source. */
export function CodeSnippet({ code, lang }: { code: string; lang?: string }) {
  const { support } = useLanguage(code.length <= MAX_CHARS ? (lang?.split(/\s/, 1)[0] ?? '') : '');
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
  sources?: { old: EditorState | undefined; new: EditorState | undefined },
) {
  const sides = { old: new Map<DiffLine, ReactNode>(), new: new Map<DiffLine, ReactNode>() };
  function get(line: DiffLine, side: 'old' | 'new' = line.kind === 'del' ? 'old' : 'new') {
    const rendered = sides[side];
    // Reuse the complete revision, including multiline lexer state. Only render
    // requested rows, independent of the fragment parser's time and hunk budgets.
    const state = sources?.[side];
    const grammar = side === 'old' ? (previousLanguage ?? language) : language;
    const number = side === 'old' ? line.oldNo : line.newNo;
    if (state && number && number > 0 && number <= state.doc.lines && !rendered.has(line)) {
      const row = state.doc.line(number);
      if (row.text === line.text) {
        rendered.set(
          line,
          syntaxLines(line.text, grammar, (_, col, word) => renderCall?.(line, col, word, side), {
            state,
            start: row.from,
          })?.[0],
        );
      }
    }
    return rendered.get(line);
  }
  let remaining = MAX_CHARS;
  let lines = MAX_LINES;
  const deadline = performance.now() + 16;
  for (const hunk of file.hunks.slice(0, 60)) {
    if (hunk.lines.length > lines) break;
    lines -= hunk.lines.length;
    for (const version of ['old', 'new'] as const) {
      const grammar = version === 'old' ? (previousLanguage ?? language) : language;
      const state = sources?.[version];
      const side = hunk.lines.filter(
        (l) => l.kind !== 'meta' && l.kind !== (version === 'old' ? 'add' : 'del'),
      );
      if (!side.length) continue;
      // A stale row can use fragment colours but never the new source's offsets.
      const needsFragment = (line: DiffLine) => {
        const n = version === 'old' ? line.oldNo : line.newNo;
        return !state || !n || n < 1 || n > state.doc.lines || state.doc.line(n).text !== line.text;
      };
      if (state && !side.some(needsFragment)) continue;
      for (const l of side) remaining -= l.text.length + 1;
      if (remaining < 0 || performance.now() >= deadline) return { get };
      const rows = syntaxLines(
        side.map((l) => l.text).join('\n'),
        grammar,
        !state && renderCall
          ? (row, col, text) => {
              const line = side[row];
              return line && renderCall(line, col, text, version);
            }
          : undefined,
      );
      if (rows)
        side.forEach((l, i) => {
          if (l.text && needsFragment(l)) sides[version].set(l, rows[i]);
        });
    }
  }
  return { get };
}
