/**
 * `pkill -f "vite" -n` on macOS: options end at the first pattern, so `-n` is a second pattern there. It
 * matches every process with "-n" in its command line, which is every agent and most apps (D137).
 */

/** Options of BSD pkill and pgrep that take a value. */
const WITH_VALUE = 'FGPUdgtu';
/** Words that can stand before the command itself. */
const BEFORE = new Set([
  'sudo',
  'command',
  'exec',
  'nohup',
  'time',
  'if',
  'then',
  'else',
  'elif',
  'while',
  'until',
  'do',
  '!',
  '{',
]);

/** The simple commands of a shell line as words. Heredoc bodies and comments are text, not commands. */
function commands(line: string): string[][] {
  const text = line.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\n|$)/g, '$3');
  const out: string[][] = [[]];
  let word: string | undefined;
  const end = () => {
    if (word !== undefined) out.at(-1)?.push(word);
    word = undefined;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === "'" || c === '"') {
      word ??= '';
      for (i++; i < text.length && text[i] !== c; i++) {
        if (c === '"' && text[i] === '\\') i++;
        word += text[i] ?? '';
      }
    } else if (c === '\\') {
      i++;
      if (text[i] !== '\n') word = (word ?? '') + (text[i] ?? '');
    } else if (c === '#' && word === undefined) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i++;
    } else if (/[;&|\n()`]/.test(c)) {
      end();
      out.push([]);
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

/** Why this command would kill unrelated processes, or undefined when it is fine. */
export function unsafeKill(
  command: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  // Linux reads options anywhere. Windows has no pkill.
  if (platform !== 'darwin' || !/\bp(kill|grep)\b/.test(command)) return undefined;
  const all = commands(command).map((words) => {
    const at = words.findIndex((w) => !BEFORE.has(w) && !/^\w+=/.test(w));
    return { name: words[at]?.split('/').at(-1), args: words.slice(at + 1) };
  });
  // pgrep only lists, unless its list goes to kill.
  const kills = all.some((c) => c.name === 'kill' || (c.name === 'xargs' && c.args.includes('kill')));
  for (const { name, args } of all) {
    if (name !== 'pkill' && !(name === 'pgrep' && kills)) continue;
    const late = lateOption(args);
    if (late)
      return (
        `Not run: on macOS ${name} reads "${late}" after the pattern as one more pattern, and that matches ` +
        `unrelated processes, including every agent session. Put all options before the pattern ` +
        `(${name} -n -f "pattern"), or kill the process id you started.`
      );
  }
  return undefined;
}
