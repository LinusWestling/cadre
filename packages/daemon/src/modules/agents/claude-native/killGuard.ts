/**
 * `pkill -f "vite" -n` on macOS: options end at the first pattern, so `-n` is a second pattern there. It
 * matches every process with "-n" in its command line, which is every agent and most apps (D137).
 */

/** Options of BSD pkill and pgrep that take a value. */
const WITH_VALUE = 'FGPUdgtu';
/** Shell words that can stand before a command. */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'while', 'until', 'do', '!', '{']);
/** Commands that run the command in their arguments, with their options that take a value. */
const WRAPPERS: Record<string, string> = {
  sudo: 'CDghpRrTtUu',
  env: 'CPSu',
  command: '',
  exec: 'a',
  nohup: '',
  time: '',
  timeout: 'ks',
  gtimeout: 'ks',
  xargs: 'EIJLnPRSs',
};
/** Their long options with the value in the next word. */
const LONG_WITH_VALUE = new Set(
  (
    '--user --group --host --prompt --chdir --chroot --role --type --close-from --command-timeout ' +
    '--other-user --unset --signal --kill-after --max-args --max-procs --max-lines --arg-file --delimiter'
  ).split(' '),
);
const SHELLS = new Set(['sh', 'bash', 'zsh']);

/**
 * The simple commands of a shell text as words, without redirections, comments and heredoc bodies. What
 * stands in `$(…)` or backticks is a command of its own. One pass: this runs before every shell command,
 * and some carry whole files. Good enough for commands as agents write them, not a full shell parser.
 */
function commands(text: string): string[][] {
  let words: string[] = [];
  const out = [words];
  let word: string | undefined;
  /** What the next word is when it is not an argument. */
  let role: 'file' | 'heredoc' | undefined;
  let quoted = false;
  const heredocs: string[] = [];
  /** Commands around the substitution or subshell being read. */
  const outer: { words: string[]; word: string; role: typeof role; quoted: boolean; close: string }[] = [];
  const end = () => {
    if (word === undefined) return;
    if (role === 'heredoc') heredocs.push(word);
    else if (!role) words.push(word);
    role = undefined;
    word = undefined;
  };
  const next = () => {
    end();
    role = undefined;
    words = [];
    out.push(words);
  };
  const open = (close: string) => {
    outer.push({ words, word: word ?? '', role, quoted, close });
    word = undefined;
    quoted = false;
    next();
  };
  const close = () => {
    end();
    role = undefined;
    const back = outer.pop();
    if (back) ({ words, word, role, quoted } = back);
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === '\\') {
      i++;
      if (text[i] !== '\n') word = (word ?? '') + (text[i] ?? '');
    } else if (c === '$' && text[i + 1] === '(') {
      i++;
      open(')');
    } else if (c === '`') {
      if (outer.at(-1)?.close === '`') close();
      else open('`');
    } else if (c === '"') {
      word ??= '';
      quoted = !quoted;
    } else if (quoted) word = (word ?? '') + c;
    else if (c === "'") {
      const to = text.indexOf("'", i + 1);
      word = (word ?? '') + text.slice(i + 1, to < 0 ? text.length : to);
      i = to < 0 ? text.length : to;
    } else if (c === '#' && word === undefined) {
      const to = text.indexOf('\n', i);
      i = (to < 0 ? text.length : to) - 1;
    } else if (c === '>' || c === '<' || (c === '&' && text[i + 1] === '>')) {
      if (word !== undefined && /^\d+$/.test(word)) word = undefined; // the 2 of `2>`
      end();
      let op = c;
      while (/[<>&|]/.test(text[i + 1] ?? '')) op += text[++i];
      if (op === '<<' && text[i + 1] === '-') i++;
      role = op === '<<' ? 'heredoc' : 'file';
    } else if (c === '(') open(')');
    else if (c === ')') {
      if (outer.at(-1)?.close === ')') close();
      else next();
    } else if (c === '\n') {
      next();
      for (const tag of heredocs.splice(0)) {
        while (i < text.length) {
          const to = text.indexOf('\n', i + 1);
          const line = text.slice(i + 1, to < 0 ? text.length : to);
          i = to < 0 ? text.length : to;
          if (line.trim() === tag) break;
        }
      }
    } else if (/[;&|]/.test(c)) next();
    else if (/\s/.test(c)) end();
    else word = (word ?? '') + c;
  }
  end();
  return out;
}

const base = (word: string | undefined) => word?.split('/').at(-1) ?? '';

/** `-fu me`: the value of the option is the next word. In `-ume` it is in the same one. */
function valueFollows(option: string, withValue: string): boolean {
  if (option.startsWith('--')) return false;
  const at = [...option].findIndex((c, n) => n > 0 && withValue.includes(c));
  return at > 0 && at === option.length - 1;
}

/** The words from the program that really runs: past `VAR=x`, `then`, `sudo -u root`, `xargs -n 1`, … */
function program(words: string[]): string[] {
  let i = 0;
  const skip = () => {
    while (i < words.length && (KEYWORDS.has(words[i] as string) || /^\w+=/.test(words[i] as string))) i++;
  };
  skip();
  while (Object.hasOwn(WRAPPERS, base(words[i]))) {
    const name = base(words[i++]);
    for (; /^-/.test(words[i] ?? ''); i++) {
      const option = words[i] as string;
      if (LONG_WITH_VALUE.has(option) || valueFollows(option, WRAPPERS[name] ?? '')) i++;
    }
    if (name.endsWith('timeout')) i++; // its duration
    skip();
  }
  return words.slice(i);
}

/** The first option that stands after a pattern, if any. */
function lateOption(args: string[]): string | undefined {
  let i = /^-(\d+|[A-Z][A-Z0-9]{2,})$/.test(args[0] ?? '') ? 1 : 0; // the signal
  for (; i < args.length; i++) {
    const a = args[i] as string;
    if (a === '--') return undefined; // what follows is meant as patterns
    if (!/^-./.test(a)) break;
    if (valueFollows(a, WITH_VALUE)) i++;
  }
  return args.slice(i + 1).find((a) => /^-./.test(a));
}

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
  for (const words of commands(command)) {
    const [path, ...args] = program(words);
    const name = base(path);
    if (SHELLS.has(name)) {
      const at = args.findIndex((a) => /^-[a-z]*c$/.test(a));
      const inner = at < 0 ? undefined : unsafeKill(args[at + 1] ?? '', platform);
      if (inner) return inner;
    }
    const late = name === 'pkill' || name === 'pgrep' ? lateOption(args) : undefined;
    if (late)
      return (
        `Not run: on macOS ${name} reads "${late}" after the pattern as one more pattern, and that ` +
        `matches unrelated processes, including every agent session. Put all options before the pattern ` +
        `(${name} -n -f "pattern"), or use the process id you started.`
      );
  }
  return undefined;
}
