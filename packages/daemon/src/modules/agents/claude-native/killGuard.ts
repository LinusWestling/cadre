/**
 * `pkill -f "vite" -n` on macOS: options end at the first pattern, so `-n` is a second pattern there. It
 * matches every process with "-n" in its command line, which is every agent and most apps (D137).
 */

/** Options of BSD pkill and pgrep that take a value. */
const WITH_VALUE = 'FGPUdgtu';
/** Shell words that can stand before a command. */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'while', 'until', 'do', '!', '{']);
/** Commands that run the command in their arguments. */
const WRAPPERS = new Set(['sudo', 'env', 'command', 'exec', 'nohup', 'time', 'timeout', 'xargs']);
const SHELLS = new Set(['sh', 'bash', 'zsh']);

/** One pass over the lines: this runs before every shell command, and some carry whole files. */
function withoutHeredocs(line: string): string {
  const out: string[] = [];
  let tag: string | undefined;
  for (const l of line.split('\n')) {
    if (tag !== undefined) {
      if (l.trim() === tag) tag = undefined;
      continue;
    }
    out.push(l);
    const m = /(?<!<)<<-?[ \t]*(?:'([^']+)'|"([^"]+)"|\\?([^\s'"<>;&|()]+))/.exec(l);
    tag = m?.[1] ?? m?.[2] ?? m?.[3];
  }
  return out.join('\n');
}

/**
 * The simple commands of a shell line as words, without redirections and comments. A `$(…)` inside double
 * quotes is a command too. Good enough for commands as agents write them, not a full shell parser.
 */
function commands(text: string): string[][] {
  const out: string[][] = [[]];
  let word: string | undefined;
  let fileNext = false;
  const end = () => {
    if (word === undefined) return;
    if (!fileNext) out.at(-1)?.push(word);
    fileNext = false;
    word = undefined;
  };
  const next = () => {
    end();
    fileNext = false;
    out.push([]);
  };
  /** Open `$(` in double quotes: how deep in parentheses each one started. */
  const quoted: number[] = [];
  let depth = 0;
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (inQuotes) {
      word ??= '';
      if (c === '"') inQuotes = false;
      else if (c === '\\') word += text[++i] ?? '';
      else if (c === '$' && text[i + 1] === '(') {
        i++;
        quoted.push(depth++);
        inQuotes = false;
        next();
      } else word += c;
    } else if (c === '"') {
      word ??= '';
      inQuotes = true;
    } else if (c === "'") {
      const close = text.indexOf("'", i + 1);
      const to = close < 0 ? text.length : close;
      word = (word ?? '') + text.slice(i + 1, to);
      i = to;
    } else if (c === '\\') {
      i++;
      if (text[i] !== '\n') word = (word ?? '') + (text[i] ?? '');
    } else if (c === '#' && word === undefined) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i++;
    } else if (c === '>' || c === '<' || (c === '&' && text[i + 1] === '>')) {
      if (word !== undefined && /^\d+$/.test(word)) word = undefined; // the 2 of `2>`
      end();
      while (/[<>&|]/.test(text[i + 1] ?? '')) i++;
      fileNext = true;
    } else if (/[;&|\n()`]/.test(c)) {
      next();
      if (c === '(') depth++;
      else if (c === ')' && --depth === quoted.at(-1)) {
        quoted.pop();
        inQuotes = true; // back in the quotes around `$(…)`
      }
    } else if (/\s/.test(c)) end();
    else word = (word ?? '') + c;
  }
  end();
  return out;
}

/** The first option that stands after a pattern, if any. */
function lateOption(args: string[]): string | undefined {
  let i = /^-(\d+|[A-Z][A-Z0-9]{2,})$/.test(args[0] ?? '') ? 1 : 0; // the signal
  for (; i < args.length; i++) {
    const a = args[i] as string;
    if (a === '--') return undefined; // what follows is meant as patterns
    if (!/^-./.test(a)) break;
    const at = [...a].findIndex((c, n) => n > 0 && WITH_VALUE.includes(c));
    if (at === a.length - 1) i++; // its value is the next word
  }
  return args.slice(i + 1).find((a) => /^-./.test(a));
}

const base = (word: string | undefined) => word?.split('/').at(-1) ?? '';
const isKill = (word: string | undefined) => ['pkill', 'pgrep'].includes(base(word));

/**
 * Why this command would hit unrelated processes, or undefined when it is fine. `pgrep` counts too: its
 * list is as wrong, and usually goes to `kill`.
 */
export function unsafeKill(
  command: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  // Linux reads options anywhere. Windows has no pkill.
  if (platform !== 'darwin' || !/\bp(kill|grep)\b/.test(command)) return undefined;
  for (const words of commands(withoutHeredocs(command))) {
    let at = words.findIndex((w) => !KEYWORDS.has(w) && !/^\w+=/.test(w));
    if (WRAPPERS.has(base(words[at])))
      at = words.findIndex((w, i) => i > at && (isKill(w) || SHELLS.has(base(w))));
    if (at < 0) continue;
    const args = words.slice(at + 1);
    if (SHELLS.has(base(words[at]))) {
      const script = args[args.findIndex((a) => /^-[a-z]*c$/.test(a)) + 1];
      const inner = script && script !== args[0] ? unsafeKill(script, platform) : undefined;
      if (inner) return inner;
      continue;
    }
    const late = isKill(words[at]) ? lateOption(args) : undefined;
    if (late)
      return (
        `Not run: on macOS ${base(words[at])} reads "${late}" after the pattern as one more pattern, and that ` +
        `matches unrelated processes, including every agent session. Put all options before the pattern ` +
        `(${base(words[at])} -n -f "pattern"), or use the process id you started.`
      );
  }
  return undefined;
}
