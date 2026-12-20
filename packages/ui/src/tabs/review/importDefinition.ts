import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { languageFor } from '../../domains/git/languages.ts';
import { type ImportTarget, namedExport, SYMBOL_LIMIT } from '../../domains/git/symbols.ts';

export interface Destination {
  path: string;
  name: string;
  from: number;
}

/** Only direct, repo-relative imports. Never run a project's resolver or search its dependencies. */
export function candidates(path: string, source: string) {
  if (!/^\.{1,2}\//.test(source) || source.length > 512 || /[\\:?#\0]/.test(source)) return [];
  const parts = path.split('/').slice(0, -1);
  for (const piece of source.split('/')) {
    if (piece === '..') {
      if (!parts.pop()) return [];
    } else if (piece && piece !== '.') parts.push(piece);
  }
  if (!parts.length || parts.includes('.git') || parts.includes('node_modules')) return [];
  const base = parts.join('/');
  if (/\.[cm]?[jt]sx?$/.test(base)) return [base];
  return ['.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js', '/index.jsx'].map(
    (ext) => base + ext,
  );
}

export async function importDefinition(
  path: string,
  { source, name }: ImportTarget,
  read: (path: string) => Promise<string | undefined>,
  live: () => boolean,
): Promise<Destination | undefined> {
  for (const file of candidates(path, source)) {
    if (!live() || file === path) return;
    const content = await read(file);
    if (content === undefined) continue;
    if (!live() || content.length > SYMBOL_LIMIT) return;
    const support = await languageFor(file)?.load();
    if (!support || !live()) return;
    const state = EditorState.create({ doc: content, extensions: [support] });
    const tree = ensureSyntaxTree(state, state.doc.length, 30);
    const target = tree && namedExport(tree, state.doc, name);
    if (target) return { path: file, name: state.sliceDoc(target.from, target.to), from: target.from };
    return;
  }
}
