import type { Text } from '@codemirror/state';
import type { Scope } from './methodScopes.ts';
import type { Definition } from './symbols.ts';

// Work on the lexer-masked text so braces, declarations and names in literals
// cannot create bindings. Offsets still address the original source.
const declaration =
  /(?:^|[(,])\s*(?:\[[^\]]{1,160}\]\s*)*((?:(?:public|private|internal|protected|static|readonly|const|volatile|required|ref|in|out|params|this|using|await|scoped)\s+)*((?:\w+\.)*\w+)(?:<[^;(){}]{1,160}>)?(?:\[\])?\??\s+(\w+))(?=\s*(?:[,)=;]|\bin\b|$))/g;
const notType =
  /^(?:return|throw|new|class|interface|record|struct|enum|namespace|using|yield|case|is|as|else|goto|await|where|from|select)$/;
const typeHeader =
  /\b((?:(?:public|private|internal|protected|abstract|sealed|static|partial|readonly)\s+)*(?:class|interface|struct|record(?:\s+(?:class|struct))?)\s+(\w+)(?:<[^;{}()]{1,160}>)?)/;

export function csharpBindings(
  doc: Text,
  code: string,
  matches: Map<number, Definition>,
  description: (doc: Text, line: number) => string,
) {
  const types = new Map<string, Definition>();
  const values = new Map<Scope, Map<string, Definition>>();
  const bases = new Set<number>();
  const typeScopes = new Set<Scope>();
  function define(from: number, name: string, start: number, end: number, kind: 'value' | 'type' = 'value') {
    const line = doc.lineAt(from).number;
    const def = {
      kind,
      from,
      to: from + name.length,
      line,
      signature: doc
        .sliceString(start, Math.min(end, start + 300))
        .trim()
        .replace(/\s+/g, ' '),
      description: description(doc, line),
    };
    matches.set(from, def);
    return def;
  }
  function bind(scope: Scope, part: string, offset: number, nested: boolean) {
    const header = typeHeader.exec(part);
    if (header) {
      typeScopes.add(scope);
      const name = header[2]!;
      const start = offset + header.index;
      const from = start + header[0].indexOf(name, header[0].search(/\b(?:class|interface|struct|record)\s/));
      types.set(name, define(from, name, start, start + header[0].length, 'type'));
      const baseList = part
        .slice(header.index + header[0].length)
        .replace(/\([^()]*\)/g, (s) => ' '.repeat(s.length))
        .split(/\bwhere\b/)[0]!;
      for (const m of baseList.matchAll(/[:,]\s*(?:\w+\.)*([A-Z]\w*)/g))
        bases.add(start + header[0].length + m.index + m[0].length - m[1]!.length);
    }
    for (const m of part.matchAll(declaration)) {
      const type = m[2]!.split('.').at(-1)!;
      if (notType.test(type)) continue;
      const name = m[3]!;
      const end = offset + m.index + m[0].length;
      const from = end - name.length;
      const parameter = m[0].startsWith('(') || m[0].startsWith(',');
      // Only parameters enter a method or lambda scope. An initialized local
      // remains visible after a LINQ lambda or object initializer closes.
      const owner = nested && !parameter && scope.parent ? scope.parent : scope;
      const initializer = part.slice(end - offset);
      const inferred = type === 'var' ? /^\s*=\s*new\s+(?:\w+\.)*([A-Z]\w*)/.exec(initializer)?.[1] : type;

      const signatureEnd = !parameter && /^\s*=([^>]|$)/.test(initializer) ? offset + part.length : end;
      const def = define(from, name, end - m[1]!.length, signatureEnd);
      // Abstract methods and interface signatures have no body for parameters to enter.
      if (parameter && !nested) continue;
      owner.bindings.set(name, inferred);
      let table = values.get(owner);
      if (!table) {
        table = new Map();
        values.set(owner, table);
      }
      table.set(name, def);
    }
  }

  function reference(scope: Scope, from: number, to: number, ambiguous: Set<string>) {
    if (matches.has(from)) return;
    const name = code.slice(from, to);
    const before = code.slice(Math.max(0, from - 64), from);
    const member = /\.\s*$/.test(before);
    if (!bases.has(from)) {
      if (member && !/\bthis\s*\.\s*$/.test(before)) return;
      for (let cur: Scope | undefined = scope; cur; cur = cur.parent) {
        if (member && !typeScopes.has(cur)) continue;
        const value = values.get(cur)?.get(name);
        if (value && (value.from <= from || typeScopes.has(cur))) {
          matches.set(from, value);
          return;
        }
      }
    }
    if (ambiguous.has(name)) return;
    const type = types.get(name);
    if (type) matches.set(from, type);
    else if (
      bases.has(from) ||
      (/^I[A-Z]\w*$/.test(name) &&
        /^\s*(?:<[^;{}()]{1,160}>)?\??(?:\s+\w+|\s*\.)/.test(code.slice(to, to + 200)))
    ) {
      matches.set(from, {
        from,
        to,
        line: doc.lineAt(from).number,
        description: '',
        signature: name,
        kind: 'type',
        imported: { source: name, name, typeOnly: true },
      });
    }
  }
  return { bind, reference, types };
}
