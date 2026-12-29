import { reviewTypeExtensions } from '@aieditor/shared';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { languageFor } from './languages.ts';
import { methods, siblingMethod } from './methodSymbols.ts';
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
  if (/\.py[wi]?$/i.test(path)) return [`${base}.py`, `${base}/__init__.py`, `${base}.pyi`];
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

// Keep each dependency parse off the critical path after the first short pass.
// Only automatic checks share jobs. A cancelled hover or jump owns its own work.
async function parseImported(state: EditorState, live: () => boolean) {
  for (let pass = 0; pass <= 16 && live(); pass++) {
    if (ensureSyntaxTree(state, state.doc.length, 8)) return state.update({}).state;
    if (pass < 16 && live()) await new Promise((resume) => setTimeout(resume, 0));
  }
}

export async function importDefinition(
  path: string,
  { source, name, member, receiver, arity, typeOnly }: ImportTarget,
  read: (path: string) => Promise<string | undefined>,
  live: () => boolean,
  typePaths?: () => Promise<string[]>,
  parsed?: Map<string, ReturnType<typeof parseImported>>,
): Promise<(Destination & Definition) | undefined> {
  let files = candidates(path, source);
  if (arity !== undefined || typeOnly) {
    const extensions = reviewTypeExtensions(path);
    if (!extensions.length || (!member && !typeOnly) || !/^[A-Z]\w*$/.test(name) || !live()) return;
    const dir = path.slice(0, path.lastIndexOf('/') + 1);
    const paths = await typePaths?.();
    if (!paths?.length) files = extensions.map((ext) => `${dir}${name}.${ext}`);
    else {
      const names = new Set([name]);
      if (extensions.some((ext) => ['rs', 'go', 'dart'].includes(ext)))
        names.add(name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase());
      const hits = paths.filter((candidate) => {
        const dot = candidate.lastIndexOf('.');
        return (
          names.has(candidate.slice(candidate.lastIndexOf('/') + 1, dot)) &&
          extensions.includes(candidate.slice(dot + 1).toLowerCase())
        );
      });
      const nearby = hits.filter((p) => p.slice(0, p.lastIndexOf('/') + 1) === dir);
      files = nearby.length ? nearby : hits;
      if (files.length !== 1) return;
    }
  }
  for (const file of files) {
    if (!live() || file === path) return;
    const content = await read(file);
    if (content === undefined) continue;
    if (!live() || content.length > SYMBOL_LIMIT) return;
    const support = await languageFor(file)?.load();
    if (!support || !live()) return;
    let job = parsed?.get(file);
    if (!job) {
      job = parseImported(EditorState.create({ doc: content, extensions: [support] }), live);
      parsed?.set(file, job);
    }
    let state = await job;
    if (!state || !live()) return;
    let tree = syntaxTree(state);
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
        state = await parseImported(state, live);
        if (!state || !live()) return;
        tree = syntaxTree(state);
      }
    }
    let target: Definition | null | undefined;
    if (typeOnly || (arity !== undefined && member)) {
      if (arity !== undefined && member) target = siblingMethod(state, name, member, arity);
      else {
        const index = methods(state);
        if (index && !index.ambiguous.has(name)) target = index.types?.get(name);
      }
    } else target = namedExport(tree, state.doc, name, member, receiver);
    if (target) return { ...target, path: file, name: state.sliceDoc(target.from, target.to) };
    return;
  }
}

/** One small, shared budget per open source file for checking colours. Explicit jumps stay independent. */
export function importChecks(
  path: string,
  read: (file: string) => Promise<string | undefined>,
  list?: () => Promise<string[]>,
) {
  const extensions = reviewTypeExtensions(path);
  let pending = 0;
  const listeners = new Set<() => void>();
  function change(delta: number) {
    const wasLoading = pending > 0;
    pending += delta;
    if (wasLoading !== pending > 0) for (const notify of listeners) notify();
  }
  let paths: Promise<string[]> | undefined;
  const typePaths = list ? () => (paths ??= list().catch(() => [])) : undefined;
  const files = new Map<string, Promise<string | undefined>>();
  const checks = new Map<string, ReturnType<typeof importDefinition>>();
  const parsed = new Map<string, ReturnType<typeof parseImported>>();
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
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    loading: () => pending > 0,
    touches(paths: string[]) {
      return paths.some(
        (p) => files.has(p) || extensions.includes(p.slice(p.lastIndexOf('.') + 1).toLowerCase()),
      );
    },
    async resolve(target: ImportTarget, fresh: typeof read, live: () => boolean, jump: boolean) {
      // A hover may join an in-flight check. Jumps always revalidate offsets.
      const cached = !jump && checks.get(JSON.stringify(target));
      if (cached) {
        const found = await cached;
        if (!live()) return;
        if (found) return found;
      }
      return importDefinition(path, target, fresh, live, typePaths);
    },
    verify(target: ImportTarget) {
      const key = JSON.stringify(target);
      let result = checks.get(key);
      if (!result) {
        if (checks.size >= 24) return Promise.resolve(false);
        result = importDefinition(path, target, once, () => true, typePaths, parsed)
          .catch(() => undefined)
          .finally(() => change(-1));
        checks.set(key, result);
        change(1);
      }
      return result.then(Boolean);
    },
  };
}
