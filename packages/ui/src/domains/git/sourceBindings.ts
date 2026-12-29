import type { Text } from '@codemirror/state';
import { declarations } from './declarations.ts';
import type { Scope } from './methodScopes.ts';
import type { Definition } from './symbols.ts';

const typeHeader =
  /\b((?:(?:public|private|internal|protected|abstract|sealed|static|partial|readonly|open|final|pub|export)\s+)*(?:class|interface|struct|trait|protocol|record(?:\s+(?:class|struct))?)\s+(\w+)(?:<[^;{}()]{1,160}>)?)/;

export function sourceBindings(
  mode: string,
  doc: Text,
  code: string,
  matches: Map<number, Definition>,
  description: (doc: Text, line: number) => string,
) {
  const types = new Map<string, Definition>();
  const values = new Map<Scope, Map<string, { defs: Definition[]; cursor: number }>>();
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
    const header =
      mode === 'go' ? /\btype\s+(\w+)\s+(?:interface|struct)\b/.exec(part) : typeHeader.exec(part);
    if (header) {
      typeScopes.add(scope);
      const name = header[2] ?? header[1]!;
      const start = offset + header.index;
      const from =
        start +
        header[0].indexOf(
          name,
          header[0].search(/\b(?:type|class|interface|struct|record|protocol|trait)\s/),
        );
      types.set(name, define(from, name, start, start + header[0].length, 'type'));
      const baseList = part
        .slice(header.index + header[0].length)
        .replace(/\([^()]*\)/g, (s) => ' '.repeat(s.length))
        .split(/\bwhere\b/)[0]!;
      for (const m of baseList.matchAll(
        /(?:[:,<]|\b(?:implements|extends|with)\b)\s*(?:(?:public|protected|private|virtual)\s+)*(?:\w+\.)*([A-Z]\w*)/g,
      ))
        bases.add(start + header[0].length + m.index + m[0].length - m[1]!.length);
    }
    if (mode === 'rust') {
      const impl = /\bimpl\s+(\w+)\s+for\b/.exec(part);
      if (impl) bases.add(offset + impl.index + impl[0].indexOf(impl[1]!));
    }
    for (const value of declarations(mode, part)) {
      const { name, type: inferred, parameter } = value;
      const owner = nested && !parameter && scope.parent ? scope.parent : scope;
      const def = define(offset + value.from, name, offset + value.start, offset + value.end);
      if (parameter && !nested) continue;
      owner.bindings.set(name, inferred);
      let table = values.get(owner);
      if (!table) {
        table = new Map();
        values.set(owner, table);
      }
      const entries = table.get(name);
      if (entries) entries.defs.push(def);
      else table.set(name, { defs: [def], cursor: 0 });
    }
  }

  // Once all declarations are known, consume occurrences in source order.
  function reference(scope: Scope, from: number, to: number, ambiguous: Set<string>) {
    if (matches.has(from)) return;
    const token = code.slice(from, to);
    const name = mode === 'shell' ? token.replace(/^\$/, '') : token;
    const before = code.slice(Math.max(0, from - 64), from);
    const member = /(?:\.|->)\s*$/.test(before);
    if (!bases.has(from)) {
      if (member && !/(?:\bthis|\bself|\$this)\s*(?:\.|->)\s*$/.test(before)) return;
      for (let cur: Scope | undefined = scope; cur; cur = cur.parent) {
        if (member && !typeScopes.has(cur)) continue;
        const entries = values.get(cur)?.get(name);
        if (!entries) continue;
        // The lexer visits uses in order. Advance past superseded bindings so a
        // long sequence of assignments takes linear time.
        while ((entries.defs[entries.cursor + 1]?.from ?? Infinity) <= from) entries.cursor++;
        const value = entries.defs[entries.cursor]!;
        if (value.from <= from || typeScopes.has(cur)) {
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
      (/^[A-Z]\w*$/.test(name) &&
        ((mode === 'go' && /\b\w+\s+$/.test(before)) ||
          /[:&]\s*$/.test(before) ||
          /^\s*(?:<[^;{}()]{1,160}>)?\??(?:\s+\$?\w+|\s*\.)/.test(code.slice(to, to + 200))))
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
