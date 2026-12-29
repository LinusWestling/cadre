export type Scope = {
  owner: string;
  parent?: Scope;
  bindings: Map<string, string | undefined>;
};

// Declarations between braces belong to their block. Parameters belong to the
// block they introduce, including when they hide a field or a static type.
function bind(scope: Scope, fragment: string, mode: string | undefined) {
  function add(receiver: string, type: string | undefined) {
    const types = scope.bindings;
    types.set(receiver, types.has(receiver) && types.get(receiver) !== type ? undefined : type);
  }
  for (const m of fragment.matchAll(
    /\b([A-Z]\w*|dynamic|var|object)(?:<[^;(){}\n]{1,120}>)?\??\s+(\w+)\b/g,
  )) {
    if (m[1] === 'var' && /^\s*=\s*new\s+[A-Z]/.test(fragment.slice(m.index + m[0].length))) continue;
    add(m[2]!, /^[A-Z]/.test(m[1]!) ? m[1] : undefined);
  }
  for (const m of fragment.matchAll(/\b(\w+)\s*(?::\s*|=\s*new\s+)([A-Z]\w*)/g)) add(m[1]!, m[2]);
  if (mode === 'go') {
    for (const m of fragment.matchAll(/\bfunc\s*\((\w+)\s+\*?(\w+)\)/g)) add(m[1]!, m[2]);
  }
}

export function receiverType(scope: Scope, receiver: string) {
  for (let cur: Scope | undefined = scope; cur; cur = cur.parent) {
    if (cur.bindings.has(receiver)) return cur.bindings.get(receiver);
  }
  return /^[A-Z]/.test(receiver) ? receiver : undefined;
}

export function methodScopes(
  code: string,
  mode: string | undefined,
  bindValues?: (scope: Scope, part: string, offset: number, nested: boolean) => void,
) {
  const types = new Set<string>();
  const ambiguous = new Set<string>();
  const root: Scope = { owner: '', bindings: new Map() };
  let current = root;
  const changes = [{ from: 0, scope: root }];
  let start = 0;
  for (const token of code.matchAll(/[{};]/g)) {
    const begin = start;
    const part = code.slice(start, token.index);
    start = token.index + 1;
    if (token[0] === '{') {
      const type =
        /\b(?:class|struct|interface|enum|record|object|trait|impl)\s+(?:class\s+|struct\s+)?(\w+)[^;{}]{0,256}$/.exec(
          part,
        )?.[1];
      let owner = type ?? current.owner;
      if (type) {
        if (types.has(type)) {
          ambiguous.add(type);
          owner = `${type}@${start}`;
        }
        types.add(type);
      }
      current = { owner, parent: current, bindings: new Map() };
      bind(current, part, mode);
      bindValues?.(current, part, begin, true);
    } else {
      // A method with an expression body has parameters but no braces.
      // Scope its bindings to this statement. Skip abstract signatures.
      if (part.includes('=>')) {
        const scope = {
          owner: current.owner,
          parent: current,
          bindings: new Map<string, string | undefined>(),
        };
        bind(scope, part, mode);
        bindValues?.(scope, part, begin, true);
        changes.push({ from: begin, scope }, { from: start, scope: current });
      } else {
        bindValues?.(current, part, begin, false);
        const open = part.indexOf('(');
        bind(current, open === -1 ? part : part.slice(0, open), mode);
      }
      if (token[0] === '}') current = current.parent ?? root;
      else continue;
    }
    changes.push({ from: start, scope: current });
  }
  bind(current, code.slice(start), mode);
  // The caller traverses method tokens in source order.
  let cursor = 0;
  return {
    ambiguous,
    at(pos: number) {
      while (changes[cursor + 1] && changes[cursor + 1]!.from <= pos) cursor++;
      return changes[cursor]!.scope;
    },
  };
}
