import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { languageFor } from './languages.ts';
import { siblingMethod } from './methodSymbols.ts';
import { type Definition, type ImportTarget, namedExport, SYMBOL_LIMIT } from './symbols.ts';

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
  // TypeScript projects commonly write the emitted .js extension in source imports.
  if (/\.[cm]?jsx?$/.test(base)) {
    const ts = base.replace(/j(sx?)$/, 't$1');
    return base.endsWith('.js') ? [base, ts, `${ts}x`] : [base, ts];
  }
  if (/\.[cm]?tsx?$/.test(base)) return [base];
  return ['.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js', '/index.jsx'].map(
    (ext) => base + ext,
  );
}

export async function importDefinition(
  path: string,
  { source, name, member, receiver, arity }: ImportTarget,
  read: (path: string) => Promise<string | undefined>,
  live: () => boolean,
): Promise<(Destination & Definition) | undefined> {
  // Languages with one file per type commonly keep siblings together. Only
  // try the exact filename, using the same revision and read budget as imports.
  const ext = /\.(cs|java|kt|swift|dart|php|scala)$/i.exec(path)?.[0];
  const files =
    arity === undefined
      ? candidates(path, source)
      : ext && member && /^[A-Z]\w*$/.test(name)
        ? [path.slice(0, path.lastIndexOf('/') + 1) + name + ext]
        : [];
  for (const file of files) {
    if (!live() || file === path) return;
    const content = await read(file);
    if (content === undefined) continue;
    if (!live() || content.length > SYMBOL_LIMIT) return;
    const support = await languageFor(file)?.load();
    if (!support || !live()) return;
    let state = EditorState.create({ doc: content, extensions: [support] });
    let tree = ensureSyntaxTree(state, state.doc.length, 30);
    if (!tree) return;
    // Lezer can recover an anonymous class as a declaration followed by a separate block.
    // Parse it as a class expression for member lookup, preserving original source offsets.
    if (name === 'default' && member) {
      const decl = tree.topNode.getChildren('ExportDeclaration').find((s) => s.getChild('default'));
      const cls = decl?.getChild('ClassDeclaration');
      const block = decl?.nextSibling;
      if (
        cls &&
        !cls.getChild('ClassBody') &&
        block?.name === 'Block' &&
        state.sliceDoc(cls.from - 1, cls.from) === ' '
      ) {
        state = state.update({
          changes: [
            { from: cls.from - 1, to: cls.from, insert: '(' },
            { from: block.to, insert: ')' },
          ],
        }).state;
        tree = ensureSyntaxTree(state, state.doc.length, 30);
        if (!tree) return;
      }
    }
    const target =
      arity !== undefined && member
        ? siblingMethod(state.update({}).state, name, member, arity)
        : namedExport(tree, state.doc, name, member, receiver);
    if (target) return { ...target, path: file, name: state.sliceDoc(target.from, target.to) };
    return;
  }
}

/** One small, shared budget per open source file for checking colours. Explicit jumps stay independent. */
export function importChecks(path: string, read: (file: string) => Promise<string | undefined>) {
  const files = new Map<string, Promise<string | undefined>>();
  const checks = new Map<string, Promise<boolean>>();
  function once(file: string) {
    let result = files.get(file);
    if (!result) {
      if (files.size >= 16) return Promise.resolve('');
      result = read(file);
      files.set(file, result);
    }
    return result;
  }
  return {
    touches(paths: string[]) {
      return paths.some((p) => files.has(p));
    },
    verify(target: ImportTarget) {
      const key = JSON.stringify(target);
      let result = checks.get(key);
      if (!result) {
        if (checks.size >= 24) return Promise.resolve(false);
        result = importDefinition(path, target, once, () => true).then(Boolean, () => false);
        checks.set(key, result);
      }
      return result;
    },
  };
}
