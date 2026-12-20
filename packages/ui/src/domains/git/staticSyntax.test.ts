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
  expect(diffSyntax(file, support).size).toBe(0);
});
