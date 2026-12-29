import { REVIEW_SOURCE_LIMIT } from '@aieditor/shared';
import { language, syntaxTree } from '@codemirror/language';
import type { EditorState, Text } from '@codemirror/state';
import { methodScopes, receiverType, type Scope } from './methodScopes.ts';
import { sourceBindings } from './sourceBindings.ts';
import type { Definition } from './symbols.ts';

type Method = Definition & { owner: string; arity: number; required: number };
type Index = {
  types: Map<string, Definition> | undefined;
  ambiguous: Set<string>;
  definitions: Map<string, Method[]>;
  matches: Map<number, Definition>;
};
const indexes = new WeakMap<ReturnType<typeof syntaxTree>, Index | null>();
const typed =
  /^(?:(?:public|private|internal|protected|static|abstract|async|virtual|override|sealed|extern|partial|readonly|unsafe|final|inline|const|suspend|open|export|unsigned|long|short|synchronized|native|mutating|ref)\s+)*(?:\w+(?:\.\w+)*(?:<[^;{}()]+>)?[?*&#[\]]*)$/;
const explicit = /(?:^|\s)(?:func(?:\s*\([^()]*\))?|fn|fun|def|function)\s*(?:self\.)?$/;
const nonTypes =
  /^(?:await|yield|throw|return|new|case|else|try|go|defer|delete|raise|print|echo|in|is|as|from|select|using|const|var|let)$/;

function description(doc: Text, line: number) {
  const rows: string[] = [];
  for (let i = line - 1; i > 0 && i >= line - 14; i--) {
    const s = doc.line(i).text.trim();
    if (/^\[.+\]$|^@\w+/.test(s)) continue;
    if (!/^(?:\/\/|\/\*|\*|#|--)/.test(s)) break;
    rows.unshift(s.replace(/^(?:\/{2,3}|\/\*+|\*\/?|#|--)/, '').replace(/\*\/$/, ''));
  }
  const raw = rows.join(' ');
  // Both tooltip renderers use plain text. Unwrap known documentation elements
  // only, so type parameters and comparisons retain their angle brackets.
  return (raw.match(/<summary>(.*?)<\/summary>/i)?.[1] ?? raw)
    .replace(/<(?:see|paramref|typeparamref)\s+(?:cref|name)="([^"]+)"\s*\/>/g, '$1')
    .replace(/<\/?(?:c|code)>/g, '')
    .replace(/<\/?para>|<br\s*\/?>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600);
}

function genericEnd(code: string, start: number) {
  if (!/\w/.test(code[start - 1] ?? '')) return;
  let depth = 1;
  for (let i = start + 1; i < Math.min(start + 200, code.length); i++) {
    const ch = code[i]!;
    if (ch === '<') depth++;
    else if (ch === '>') {
      if (--depth) continue;
      const after = code.slice(i + 1, i + 80);
      if (
        /^\s*\(/.test(after) ||
        (/\b[A-Z]\w*$/.test(code.slice(Math.max(start - 80, 0), start)) && /^\??\s+\w+\s*[,)=]/.test(after))
      )
        return i;
      return;
    } else if (!/[\w.,?\s[\]]/.test(ch)) return;
  }
}

// Delimiters in strings and comments were masked by the language lexer. Stop
// at a budget even for an incomplete or generated signature.
function parameters(code: string, at: number) {
  const open = /^\s*(?:<[^;{}()]{1,200}>)?\s*\(/.exec(code.slice(at, at + 256));
  if (!open) return;
  const start = at + open[0].length;
  let depth = 0,
    arity = 0,
    optional = 0,
    part = start;
  for (let i = start; i < Math.min(code.length, start + 1500); i++) {
    const ch = code[i]!;
    if (!depth && (ch === ',' || ch === ')')) {
      const param = code.slice(part, i).trim();
      if (param && !/^(?:&(?:mut )?)?self$/.test(param)) {
        arity++;
        if (param.includes('=') || param.startsWith('params ')) optional++;
      }
      if (ch === ')') return { arity, required: arity - optional, end: i + 1 };
      part = i + 1;
    } else if (ch === '<' && !depth) {
      // Only skip a type argument list followed by a call, or a generic
      // parameter type. Comparisons such as a < b, c > d are two arguments.
      const end = genericEnd(code, i);
      if (end !== undefined) i = end;
    } else if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch) && depth) depth--;
  }
}

function pick(list: Method[] | undefined, owner: string, arity: number) {
  const candidates = list?.filter((m) => m.owner === owner && arity >= m.required && arity <= m.arity);
  return candidates?.length === 1 ? candidates[0] : undefined;
}

function build(state: EditorState): Index | null {
  const doc = state.doc;
  const mode = state.facet(language)?.name;
  const shell = mode === 'shell' || mode === 'powershell';
  const text = doc.toString();
  // Source positions are UTF-16 offsets, including when a string contains emoji.
  const masked = text.split('');
  const names: { from: number; to: number; method: boolean }[] = [];
  let methodCount = 0;
  syntaxTree(state).iterate({
    enter({ name, from, to }) {
      const method = name === 'method';
      if (method) methodCount++;
      if (method || name.startsWith('variableName') || name === 'typeName') names.push({ from, to, method });
      if (/^(comment|string|regexp)/.test(name)) {
        masked.fill(' ', from, to);
        // An argument consisting only of a string still counts.
        if (!name.startsWith('comment')) masked[from] = '0';
      }
    },
  });
  if (methodCount > 3000) return null;
  const code = masked.join('');
  const definitions = new Map<string, Method[]>();
  const matches = new Map<number, Definition>();
  const calls: {
    from: number;
    to: number;
    name: string;
    owner: string;
    arity: number;
    receiver?: string | undefined;
    scope: Scope;
  }[] = [];
  const symbols = sourceBindings(mode ?? '', doc, code, matches, description);
  const scopes = methodScopes(code, mode, symbols.bind);
  for (const { from, to, method } of names) {
    const scope = scopes.at(from);
    if (!method) {
      symbols.reference(scope, from, to, scopes.ambiguous);
      continue;
    }
    const name = text.slice(from, to);
    let owner = scope.owner;
    const before = code.slice(Math.max(0, from - 320), from);
    const prefix = before
      .split(/[;{}\n]/)
      .at(-1)!
      .trim()
      .replace(/^(?:\[.+?\]\s*)+/, '')
      .replace(/^(?:public|private|protected)\s*:\s*/, '');
    const assignment = /^\s*<-\s*function/.exec(code.slice(to, to + 64));
    const args =
      parameters(code, to + (assignment?.[0].length ?? 0)) ??
      (shell ? { arity: 0, required: 0, end: to } : undefined);
    if (!args) continue;
    const tail = code.slice(args.end, args.end + 150).trimStart();
    const sql = mode === 'sql' && /\bfunction\s+(?:\w+\.)?$/i.test(prefix);
    if (sql) owner = /(\w+)\.$/.exec(prefix)?.[1] ?? '';
    const go = mode === 'go' && /^func\s*\(\w+\s+\*?(\w+)\)$/.exec(prefix);
    if (go) owner = go[1]!;
    const goInterface = mode === 'go' && scope.contract && !prefix;
    const declaration = shell
      ? /\bfunction$/i.test(prefix) || tail.startsWith('{')
      : goInterface ||
        sql ||
        assignment ||
        explicit.test(prefix) ||
        (!nonTypes.test(prefix) &&
          typed.test(prefix) &&
          /^(?:\{|=>|=\s*0|;|where\b|throws\b|const\b|noexcept\b)/.test(tail));
    if (declaration) {
      const row = doc.lineAt(from);
      const method: Method = {
        from,
        to,
        owner,
        arity: args.arity,
        required: args.required,
        line: row.number,
        signature: `${prefix} ${text.slice(from, args.end)}`.trim().replace(/\s+/g, ' '),
        description: description(doc, row.number),
      };
      const list = definitions.get(name) ?? [];
      list.push(method);
      definitions.set(name, list);
      matches.set(from, method);
    } else {
      const qualified = /(?:([\w$]+)\s*\??)?(?:\.|::|->)\s*$/.exec(before);
      calls.push({
        scope,
        from,
        to,
        name,
        owner,
        arity: args.arity,
        receiver: qualified ? (qualified[1] ?? '?') : undefined,
      });
    }
  }
  for (const { from, to, name, owner, arity, receiver, scope } of calls) {
    const local = !receiver || /^(?:this|self|\$this|Self)$/.test(receiver);
    let type: string | undefined = owner;
    if (!local) {
      type = mode === 'sql' ? receiver : receiverType(scope, receiver);
      if (!type || scopes.ambiguous.has(type)) continue;
    }
    const found = pick(definitions.get(name), type, arity);
    if (found) matches.set(from, found);
    else if (
      !local &&
      [
        'csharp',
        'java',
        'kotlin',
        'swift',
        'dart',
        'php',
        'scala',
        'cpp',
        'objectivecpp',
        'objectivec',
        'rust',
        'go',
      ].includes(mode ?? '') &&
      type !== owner &&
      /^[A-Z]\w*$/.test(type) &&
      !definitions.get(name)?.some((m) => m.owner === type)
    ) {
      matches.set(from, {
        from,
        to,
        line: doc.lineAt(from).number,
        description: '',
        signature: name,
        imported: { source: type, name: type, member: name, arity },
      });
    }
  }
  return { types: symbols.types, matches, definitions, ambiguous: scopes.ambiguous };
}

export function methods(state: EditorState) {
  const tree = syntaxTree(state);
  if (
    tree.topNode.name !== 'Document' ||
    state.doc.length > REVIEW_SOURCE_LIMIT ||
    tree.length !== state.doc.length
  )
    return;
  if (!indexes.has(tree)) indexes.set(tree, build(state));
  return indexes.get(tree);
}

export function siblingMethod(state: EditorState, owner: string, name: string, arity: number) {
  const index = methods(state);
  if (!index || index.ambiguous.has(owner)) return;
  return pick(index.definitions.get(name), owner, arity);
}
