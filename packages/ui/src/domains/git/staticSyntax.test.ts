import type { DiffLine, GitDiffFile } from '@aieditor/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { languageFor } from './languages.ts';
import { diffSyntax, syntaxLines } from './staticSyntax.tsx';

it('loads the matching grammar for paths and language labels, once per language', async () => {
  for (const label of ['ts', 'tsx', 'jsx', 'js', 'py', 'json', 'html', 'css', 'yaml', 'markdown']) {
    const entry = languageFor(label);
    expect(await entry?.load()).toBeDefined();
    expect(entry?.load()).toBe(languageFor(`dir/file.${label.toUpperCase()}`)?.load());
  }
  expect(languageFor('typescript')).toBe(languageFor('utils.cts'));
  expect(languageFor('file.txt')).toBeUndefined();
  expect(languageFor('constructor')).toBeUndefined();
});

it('preserves newlines and plain text across multiline tokens and escapes markup', async () => {
  const support = await languageFor('typescript')?.load();
  if (!support) throw Error('missing grammar');
  const rows = syntaxLines('/* hi\n\nthere */\nexport const x = "<img>";\n', support);
  expect(rows?.map((row) => renderToStaticMarkup(row))).toEqual([
    '<span class="syn-comment">/* hi</span>',
    '',
    '<span class="syn-comment">there */</span>',
    '<span class="syn-keyword">export</span> <span class="syn-keyword">const</span> x = <span class="syn-string">&quot;&lt;img&gt;&quot;</span>;',
    '',
  ]);
  expect(syntaxLines('x'.repeat(32001), support)).toBeUndefined();
  expect(syntaxLines('\n'.repeat(800), support)).toBeUndefined();
});

it('parses each hunk side separately and falls back on oversized diffs', async () => {
  const support = await languageFor('example.ts')?.load();
  if (!support) throw Error('missing grammar');
  const lines: DiffLine[] = [
    { kind: 'del', text: '/* old' },
    { kind: 'add', text: 'const x = 1;' },
    { kind: 'del', text: 'still old */' },
  ];
  const file: GitDiffFile = {
    path: 'example.ts',
    status: 'modified',
    binary: false,
    additions: 1,
    deletions: 2,
    hunks: [{ id: 'a', header: '', oldStart: 1, oldLines: 2, newStart: 1, newLines: 1, lines }],
  };
  const map = diffSyntax(file, support);
  expect(lines.map((l) => renderToStaticMarkup(map.get(l)))).toEqual([
    '<span class="syn-comment">/* old</span>',
    '<span class="syn-keyword">const</span> x = <span class="syn-number">1</span>;',
    '<span class="syn-comment">still old */</span>',
  ]);
  lines.push({ kind: 'del', text: 'x'.repeat(32001) });
  const oversized = diffSyntax(file, support);
  for (const line of lines) expect(oversized.get(line)).toBeUndefined();
});

it.each(['add', 'del'] as const)('keeps context syntax separate when a %s opens a comment', async (kind) => {
  const support = await languageFor('example.ts')?.load();
  if (!support) throw Error('missing grammar');
  const context: DiffLine = { kind: 'context', text: 'const x = 1;' };
  const lines: DiffLine[] = [{ kind, text: '/*' }, context, { kind, text: '*/' }];
  const additions = kind === 'add' ? 2 : 0;
  const deletions = 2 - additions;
  const file: GitDiffFile = {
    path: 'example.ts',
    status: 'modified',
    binary: false,
    additions,
    deletions,
    hunks: [
      {
        id: 'a',
        header: '',
        oldStart: 1,
        oldLines: 1 + deletions,
        newStart: 1,
        newLines: 1 + additions,
        lines,
      },
    ],
  };
  const syntax = diffSyntax(file, support);
  const old = renderToStaticMarkup(syntax.get(context, 'old'));
  const current = renderToStaticMarkup(syntax.get(context, 'new'));
  expect(old).toContain(kind === 'add' ? 'syn-keyword' : 'syn-comment');
  expect(current).toContain(kind === 'add' ? 'syn-comment' : 'syn-keyword');
  expect(renderToStaticMarkup(syntax.get(context))).toBe(current);
});

it.each(['swift', 'rs', 'go', 'cs', 'java'])(
  'keeps fallback token colours for .%s in the editor',
  async (ext) => {
    const support = await languageFor(`src/file.${ext}`)?.load();
    if (!support) throw Error('missing editor colours');
    const rows = syntaxLines('return "hello" + 42 // example', support);
    expect(renderToStaticMarkup(rows?.[0])).toBe(
      '<span class="syn-keyword">return</span> <span class="syn-string">&quot;hello&quot;</span> + <span class="syn-number">42</span> <span class="syn-comment">// example</span>',
    );
  },
);

it('offers both sides of a diff for navigation with the correct line and column', async () => {
  const language = await languageFor('example.ts')?.load();
  if (!language) throw Error('missing grammar');
  const removed: DiffLine = { kind: 'del', text: 'old()', oldNo: 1 };
  const added: DiffLine = { kind: 'add', text: '  item.clear()', newNo: 1 };
  const file: GitDiffFile = {
    path: 'example.ts',
    status: 'modified',
    binary: false,
    additions: 1,
    deletions: 1,
    hunks: [
      { id: 'one', header: '', oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [removed, added] },
    ],
  };
  const seen: string[] = [];
  diffSyntax(file, language, (line, col, text, side) => {
    seen.push(`${side}:${side === 'old' ? line.oldNo : line.newNo}:${col}:${text}`);
    return undefined;
  });
  expect(seen).toEqual(['old:1:0:old', 'new:1:7:clear']);
});
