export type Scope = {
  owner: string;
  contract?: boolean;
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
  const script = mode === 'ruby' || mode === 'lua';
  // Keep the two semicolons of a C-style for header with the loop scope.
  const loopHeader = /^\s*for\s*\(/;
  // A for initializer declares locals inside the loop. Keep the condition
  // and increment out of its comma-separated names.
  function bindHeader(scope: Scope, part: string, begin: number, prefix: number) {
    bind(scope, part, mode);
    const end = prefix ? part.indexOf(';') : -1;
    if (end < 0) return bindValues?.(scope, part, begin, true);
    bindValues?.(scope, part.slice(prefix, end), begin + prefix, false);
    bindValues?.(scope, part.slice(end + 1), begin + end + 1, false);
  }
  let headerSemis = 0;
  const separators = script ? /[{};\n]/g : /[{};]/g;
  for (const token of code.matchAll(separators)) {
    const begin = start;
    const part = code.slice(start, token.index);
    const loop = script ? 0 : (loopHeader.exec(part)?.[0].length ?? 0);
    if (loop && token[0] === ';' && headerSemis++ < 2) continue;
    headerSemis = 0;
    start = token.index + 1;
    const openScript =
      script &&
      token[0] === '\n' &&
      /^\s*(?:(?:local\s+)?function|def|class|module|if|unless|while|for|case|begin)\b/.test(part);
    if (token[0] === '{' || openScript) {
      const goType = mode !== 'go' ? null : /\btype\s+(\w+)\s+(interface|struct)\s*$/.exec(part);
      const impl = mode !== 'rust' ? null : /\bimpl\s+(?:\w+\s+for\s+)?(\w+)\s*$/.exec(part);
      const type =
        goType?.[1] ??
        impl?.[1] ??
        /\b(?:class|struct|interface|enum|record|object|trait|protocol)\s+(?:class\s+|struct\s+)?(\w+)[^;{}]{0,256}$/.exec(
          part,
        )?.[1];
      let owner = type ?? current.owner;
      if (type && !impl) {
        if (types.has(type)) {
          ambiguous.add(type);
          owner = `${type}@${start}`;
        }
        types.add(type);
      }
      current = {
        owner,
        parent: current,
        bindings: new Map(),
        contract: goType?.[2] === 'interface',
      };
      if (loop) changes.push({ from: begin, scope: current });
      bindHeader(current, part, begin, loop);
    } else {
      // A method with an expression body has parameters but no braces.
      // Scope its bindings to this statement. Skip abstract signatures.
      if (loop || part.includes('=>')) {
        const scope = {
          owner: current.owner,
          parent: current,
          bindings: new Map<string, string | undefined>(),
        };
        bindHeader(scope, part, begin, loop);
        changes.push({ from: begin, scope }, { from: start, scope: current });
      } else {
        const open = part.indexOf('(');
        bind(current, open === -1 ? part : part.slice(0, open), mode);
        bindValues?.(current, part, begin, false);
      }
      if (token[0] === '}' || (script && /^\s*end\b/.test(part))) current = current.parent ?? root;
      else continue;
    }
    changes.push({ from: start, scope: current });
  }
  bind(current, code.slice(start), mode);
  bindValues?.(current, code.slice(start), start, false);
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
