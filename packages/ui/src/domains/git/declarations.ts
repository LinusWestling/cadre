// Inputs are fragments between statement/block boundaries, with strings and
// comments masked. Match declarations only in languages that use that syntax.
const typed =
  /(?:^|[(,])\s*(?:\[[^\]]{1,160}\]\s*)*((?:(?:public|private|internal|protected|static|readonly|const|volatile|required|ref|in|out|params|this|using|await|scoped|final|late|unsigned|long|extern|mutable|register)\s+)*((?:\w+\.)*\w+)(?:<[^;(){}]{1,160}>)?(?:\[\])?\??(?:\s+[*&]*|[*&]+\s*)(\w+))(?=\s*(?:[,)=;]|\bin\b|$))/g;
const notType =
  /^(?:return|throw|new|class|interface|record|struct|enum|namespace|using|yield|case|is|as|else|goto|await|where|from|select|implements|extends|package|import|protocol)$/;
const cFamily = new Set(['csharp', 'java', 'cpp', 'c', 'objectivec', 'objectivecpp', 'dart']);
const colonTypes = new Set(['swift', 'kotlin', 'scala', 'rust']);
const assignments: Record<string, RegExp> = {
  go: /^\s*(?:(?:var|const)\s+(\w+)(?:\s+\*?(\w+))?|(\w+)\s*:=)/,
  ruby: /^\s*(@?\w+)\s*=(?![=>~])/,
  lua: /^\s*(?:local\s+)?(\w+)\s*=(?!=)/,
  r: /^\s*([\w.]+)\s*(?:<-|=(?!=))/,
  php: /^\s*(?:(?:private|protected|public|static|readonly)\s+)*(?:\??(\w+)\s+)?(\$\w+)\s*(?:=|$)/,
  sql: /^\s*declare\s+(@\w+)\b/i,
  shell: /^\s*(?:(?:local|declare|export|readonly)\s+)?(\w+)=/,
  powershell: /^\s*(?:\[\w+\])?(\$\w+)\s*=(?!=)/,
};
type Value = {
  name: string;
  type?: string | undefined;
  from: number;
  start: number;
  end: number;
  parameter?: boolean;
};

// A comparison such as a < b must not hide a later argument or declarator.
export function genericEnd(code: string, start: number) {
  if (!/\w/.test(code[start - 1] ?? '')) return;
  let depth = 1;
  for (let i = start + 1; i < Math.min(start + 200, code.length); i++) {
    const ch = code[i]!;
    if (ch === '<') depth++;
    else if (ch === '>') {
      if (--depth) continue;
      const after = code.slice(i + 1, i + 80);
      if (
        /^\s*(?:\(|\.|::)/.test(after) ||
        (/\b[A-Z]\w*$/.test(code.slice(Math.max(start - 80, 0), start)) && /^\??\s+\w+\s*[,)=]/.test(after))
      )
        return i;
      return;
    } else if (!/[\w.,?\s[\]]/.test(ch)) return;
  }
}

// Look only at top-level commas. Arguments to calls and generic types can
// contain their own commas, and literal contents are already masked.
function* additionalNames(part: string, end: number) {
  let depth = 0;
  for (let i = end; i < part.length; i++) {
    const ch = part[i]!;
    if (ch === '<' && !depth) i = genericEnd(part, i) ?? i;
    else if ('(['.includes(ch)) depth++;
    else if (')]'.includes(ch) && depth) depth--;
    else if (ch === ',' && !depth) {
      const next = /^\s*[*&]*(\w+)(?=\s*(?:[,=;]|$))/.exec(part.slice(i + 1));
      if (next) yield { name: next[1]!, from: i + 1 + next[0].length - next[1]!.length };
    }
  }
}

export function* declarations(mode: string, part: string): Generator<Value> {
  if (cFamily.has(mode)) {
    for (const m of part.matchAll(typed)) {
      const type = m[2]!.split('.').at(-1)!;
      if (notType.test(type)) continue;
      const name = m[3]!;
      const end = m.index + m[0].length;
      const outLocal = mode === 'csharp' && /^out\s+var\s+/.test(m[1]!);
      const parameter = !outLocal && (m[0].startsWith('(') || m[0].startsWith(','));
      const init = part.slice(end);
      const inferred = /^(?:var|auto|final|const)$/.test(type)
        ? /^\s*=\s*(?:new\s+)?(?:\w+\.)*([A-Z]\w*)/.exec(init)?.[1]
        : type;
      if (!parameter && !outLocal) {
        for (const extra of additionalNames(part, end))
          yield { ...extra, type: inferred, start: end - m[1]!.length, end: part.length };
      }
      yield {
        name,
        type: inferred,
        from: end - name.length,
        start: end - m[1]!.length,
        end: !parameter && /^\s*=(?!>)/.test(init) ? part.length : end,
        parameter,
      };
    }
    return;
  }
  if (colonTypes.has(mode)) {
    for (const m of part.matchAll(
      /(?:^|\n)([ \t]*(?:(?:public|private|internal|protected|static|lazy|pub)\s+)*(?:let|var|val|const)\s+(?:mut\s+)?)(\w+)(?:\s*:\s*[&*]?(\w+))?[^\n]*/g,
    )) {
      const name = m[2]!;
      const start = m.index + m[0].search(/\S/);
      const from = m.index + (m[0].startsWith('\n') ? 1 : 0) + m[1]!.length;
      const type = m[3] ?? /=\s*(?:new\s+)?([A-Z]\w*)\s*(?:\(|::|$)/.exec(m[0])?.[1];
      yield { name, type, from, start, end: m.index + m[0].length };
    }
  }
  const assignment = assignments[mode];
  if (assignment) {
    for (const row of part.matchAll(/[^\n]+/g)) {
      const m = assignment.exec(row[0]);
      if (!m) continue;
      const name = (mode === 'php' ? m[2] : (m[1] ?? m[3]))!;
      const type = (mode === 'php' ? m[1] : m[2]) ?? /(?:=|<-)\s*(?:new\s+|&)?([A-Z]\w*)/.exec(row[0])?.[1];
      yield {
        name,
        type,
        from: row.index + m[0].indexOf(name),
        start: row.index + row[0].search(/\S/),
        end: row.index + row[0].length,
      };
    }
  }
  if (mode === 'php' && !/\bfunction\b/.test(part)) return;
  const params = colonTypes.has(mode)
    ? /[(,]\s*(?:_\s+|mut\s+)?(\w+)\s*:\s*&?(?:mut\s+)?(\w+)/g
    : mode === 'go'
      ? /[(,]\s*(\w+)\s+\*?(\w+)/g
      : mode === 'php'
        ? /[(,]\s*(?:\??(\w+)\s+)?&?(\$\w+)/g
        : /^(?:\s*(?:def|(?:local\s+)?function)\b|.*?<-\s*function\b)/.test(part) &&
            ['ruby', 'lua', 'r'].includes(mode)
          ? /[(,]\s*(\w+)/g
          : mode === 'powershell' && /\bparam\s*\(/i.test(part)
            ? /[(,]\s*(?:\[\w+\])?(\$\w+)/g
            : undefined;
  if (params)
    for (const m of part.matchAll(params)) {
      const name = (mode === 'php' ? m[2] : m[1])!;
      const from = m.index + m[0].indexOf(name);
      yield {
        name,
        type: mode === 'php' ? m[1] : m[2],
        from,
        start: m.index + 1,
        end: m.index + m[0].length,
        parameter: true,
      };
    }
}
