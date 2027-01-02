/**
 * The PTY input gate for Claude native mode (ARCHITECTURE §4.3, D22).
 *
 * The daemon is the only writer of a UI or phone prompt into Claude's PTY. Text typed at the
 * wrong moment is keyboard-equivalent: pasted text plus Enter with a dialog open approved the
 * pending command, and a leading `!` ran a shell command with no prompt (research §3). So this
 * file decides *whether* we may write, and *what* bytes we write. Everything here is pure, so
 * each rule has its own unit test (test/claude-native-gate.test.ts).
 *
 * Rules:
 *  1. Never write while a dialog may be open (hook state + screen state, refuse when unsure).
 *  2. Strip control characters (incl. ESC, which could end the bracketed paste early); keep \n, \t.
 *  3. Prefix a space before `!` or `/`, except for a short /btw side question (the terminal is exempt:
 *     its keystrokes go straight to the PTY via terminal.write and never through this gate).
 *  4. Refuse when Claude's input box holds a draft (draft and paste would merge).
 *  5. Confirm delivery by the matching UserPromptSubmit hook; never paste twice. Enter is pressed once more when
 *     our text is still in the box: Claude ignores the key while it reads a paste.
 *  6. Deliver with bracketed paste + a separate Enter; long text gets one short typed lead line.
 *  7. Hub messages never come here (asyncRewake instead). 8. Approvals never come here (hook reply).
 */

export const PASTE_START = '\x1b[200~';
export const PASTE_END = '\x1b[201~';
export const ENTER = '\r';
/** Claude Code collapses pastes over 800 chars or 3 lines (research §3). */
export const LONG_PASTE_CHARS = 800;
export const LONG_PASTE_LINES = 3;
/** Typed before a long paste so the model reads the paste as the request (effect unverified). */
export const LONG_PASTE_LEAD = 'Do what the pasted text asks: ';
export const MAX_PROMPT_CHARS = 100_000;
/** The desktop user typed into Claude's terminal this recently: don't interleave with them. */
export const TYPING_QUIET_MS = 1500;

/**
 * Replies a terminal emulator sends on its own (xterm.js in the view answers claude's queries):
 * device attributes `CSI ? … c` / `CSI > … c`, cursor position `CSI … R`, status `CSI … n`,
 * focus in/out `CSI I` / `CSI O`, mode reports `CSI ? … $ y`, kitty keyboard `CSI ? … u`, window
 * reports `CSI … t`, OSC colour replies and DCS (XTVERSION, DECRQSS). Keys never look like these:
 * arrows are `CSI A–D`, function keys end in `~`.
 */
const TERMINAL_REPORT =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matches escape sequences
  /\x1b\[[?>=]?[\d;]*(?:\$y|[cRnIOtu])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\/g;

/** True when `data` is only automatic terminal replies, so it must not count as the user typing. */
export function isTerminalReport(data: string): boolean {
  return data.length > 0 && data.replace(TERMINAL_REPORT, '') === '';
}

/* ------------------------------------------------------------------ rules 2 + 3 */

export interface SanitizeResult {
  text: string;
  /** What was changed, for the log (never the text itself). */
  stripped: number;
  prefixedSpace: boolean;
}

/**
 * Rules 2 and 3. Removes every C0 control except \n and \t (so ESC, BEL, NUL, backspace, \r, …),
 * DEL, and C1 controls (0x80–0x9f, which some terminals treat as CSI). Normalises CRLF / CR to \n.
 * Drops leading blank lines, then prefixes one space when the first character is `!` or `/`.
 * Throws on empty or oversize text.
 */
export function sanitizePrompt(input: string, allowSideQuestion = false): SanitizeResult {
  if (input.length > MAX_PROMPT_CHARS)
    throw new GateError('too-long', 'The prompt is too long for the terminal');
  const normalised = input.replace(/\r\n?/g, '\n');
  let stripped = 0;
  let out = '';
  for (const ch of normalised) {
    const c = ch.codePointAt(0) ?? 0;
    const control = (c < 0x20 && ch !== '\n' && ch !== '\t') || c === 0x7f || (c >= 0x80 && c <= 0x9f);
    if (control) stripped += 1;
    else out += ch;
  }
  // Leading newlines/tabs carry no meaning and would hide a `!` / `/` from rule 3.
  out = out.replace(/^[\n\t]+/, '').replace(/\s+$/, '');
  if (!out.trim()) throw new GateError('empty', 'Nothing to send');
  const prefixedSpace =
    out.startsWith('!') || (out.startsWith('/') && !(allowSideQuestion && isSideQuestion(out)));
  if (prefixedSpace) out = ` ${out}`;
  return { text: out, stripped, prefixedSpace };
}

export function isSideQuestion(text: string): boolean {
  return text.length <= LONG_PASTE_CHARS && /^\/btw[ \t]+\S[^\r\n]*$/.test(text);
}

/* ------------------------------------------------------------------ rule 6 */

export interface InjectionPlan {
  /** Plain keystrokes typed first (only for long text), or ''. */
  lead: string;
  /** The bracketed paste, markers included. */
  paste: string;
  /** Written separately after the gate is re-checked. */
  enter: string;
}

/** The TUI reads images from file paths in the prompt. */
export const imageNote = (files: readonly string[]): string =>
  files.length ? `\n\nAttached image${files.length > 1 ? 's' : ''}:\n${files.join('\n')}` : '';
// Without a text of its own the message starts with the note.
const IMAGE_PATHS = /((?:^|\n\n)Attached images?:)\n[\s\S]*$/;
export const hasImages = (text: string): boolean => IMAGE_PATHS.test(text);

/** Is more in the input box than the typed lead line? Claude shows a paste only once it has read its images. */
export function pasteShown(draft: string, lead: string): boolean {
  const squash = (s: string) => s.replace(/\s+/g, '');
  return squash(draft).length > squash(lead).length;
}

/** Rule 6. `text` must come from `sanitizePrompt` (no ESC, so it can't end the paste early). */
export function planInjection(text: string): InjectionPlan {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rule 6 refuses control characters
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(text))
    throw new GateError('unsafe', 'Unsanitised text reached the gate');
  const long = text.length > LONG_PASTE_CHARS || text.split('\n').length > LONG_PASTE_LINES;
  return { lead: long ? LONG_PASTE_LEAD : '', paste: `${PASTE_START}${text}${PASTE_END}`, enter: ENTER };
}

/* ------------------------------------------------------------------ screen state (rules 1 + 4) */

/**
 * One visible row of the headless terminal. `dim[i]` is true when text[i] is drawn dim (placeholder),
 * `bg[i]` when it has a non-default background (Claude draws past and queued prompts on a grey band),
 * `inverse[i]` when it is drawn reversed (Claude's own cursor).
 */
export interface ScreenRow {
  text: string;
  dim: boolean[];
  bg?: boolean[];
  inverse?: boolean[];
}

/**
 * Claude at work shows "esc to interrupt" in its footer (other hints may follow it; a narrow terminal cuts it off)
 * and a spinner line, "✻ Baking… (8s · ↓ 106 tokens)", above the input box. A finished turn reads "✻ Baked for 8s".
 * An idle input box is not evidence of work.
 */
export function showsWork(rows: ScreenRow[]): boolean {
  const input = findInput(rows);
  if (!input.found) return false;
  if (rows.slice(input.end + 1).some((row) => /(?:^| · )\s*esc to interrupt\b/i.test(row.text))) return true;
  // A status line, a tip or the task list may sit between the spinner and the input box.
  return rows
    .slice(0, input.row)
    .filter((row) => row.text.trim())
    .slice(-12)
    .some((row) => /^\s*[✢✳✶✻✽·*] \S[^()]*…(?: \(|\s*$)/.test(row.text));
}

export interface ScreenState {
  /** The dialog marker found on screen, or null. */
  dialog: string | null;
  /** Claude's input box: found, and its non-placeholder text. */
  input: { found: boolean; draft: string };
}

/**
 * Markers of dialogs that a stray Enter would answer. Real Claude Code 2.x wording (research) and
 * W0's fake TUI. Scanned over the visible screen except what is certainly no dialog (`isConversation`):
 * any other false positive only refuses (fails closed).
 */
export const DIALOG_MARKERS: { name: string; re: RegExp }[] = [
  { name: 'permission', re: /Do you want to (proceed|make this edit|create|allow|run)/i },
  { name: 'options', re: /^[\s│|]*[❯›>]\s*1\.\s+\S/ },
  { name: 'esc-to-cancel', re: /Esc to cancel/i },
  { name: 'enter-to-confirm', re: /Enter to (confirm|select|continue|submit)/i },
  { name: 'trust', re: /Do you trust the files in this folder/i },
  { name: 'plan', re: /Would you like to proceed\?/i },
  { name: 'resume', re: /^\s*Resume this conversation\?/i },
  { name: 'yes-no', re: /(?:\[y\/n\]|\(y\/n\))\s*[:?]?\s*$/i },
  { name: 'question', re: /\bChoose an option\b|\bSelect an option\b/i },
];

const RULE = /^[\s]*[╭╰├└┌]?─{8,}/;
/** Claude Code 2.1.318 draws `❯` followed by a NO-BREAK SPACE (U+00A0), older builds `> `. */
const PROMPT = /^(\s*[│|]?\s*)([>❯])([ \u00a0]|$)/;
/** A highlighted choice in a selector without numbers, e.g. the trust dialog's `❯ No, exit`. */
const SELECTOR = /^[\s│|]*❯[ \u00a0]+\S/;

/**
 * Never a dialog, whatever it says:
 *  - the rows of the input box, and past or queued prompts in the transcript (`❯ …` on a coloured band).
 *    A message like `1. Yes` / `2. No` looks just like options;
 *  - everything above the input box: Claude draws a dialog in place of the box, so that is the conversation.
 *    Command output there can look like a selector (vitest prints ` ❯ some.test.ts`). Not when the box starts
 *    like an option: then it may be a dialog's own list between two rules.
 */
function isConversation(r: ScreenRow, i: number, input: InputBox): boolean {
  return (i < input.end && (i >= input.row || !input.option)) || Boolean(r.bg?.[r.text.search(/\S/)]);
}

export function analyzeScreen(rows: ScreenRow[]): ScreenState {
  const input = findInput(rows);
  let dialog: string | null = null;
  for (const [i, r] of rows.entries()) {
    if (isConversation(r, i, input)) continue;
    const m = DIALOG_MARKERS.find((d) => d.re.test(r.text));
    if (m) {
      dialog = m.name;
      break;
    }
  }
  // Any other `❯ text` row is a selector cursor.
  if (!dialog && rows.some((r, i) => !isConversation(r, i, input) && SELECTOR.test(r.text)))
    dialog = 'selector';
  return { dialog, input: { found: input.found, draft: input.draft } };
}

// Only the visible dialog, bounded even on very large displays. Keep the question and
// descriptions above the selector, stopping at the rule separating it from chat.
export function dialogRows(rows: ScreenRow[]): ScreenRow[] {
  const end = rows.findLastIndex((r) => r.text.trim()) + 1;
  const marker = rows.findLastIndex(
    (r) => DIALOG_MARKERS.some((m) => m.re.test(r.text)) || SELECTOR.test(r.text),
  );
  const rule = rows.slice(0, marker < 0 ? end : marker).findLastIndex((r) => RULE.test(r.text));
  return rows.slice(Math.max(rule + 1, end - 32), end);
}

/** A numbered option row: optional border, optional cursor, `N.` and its label. */
const NUMBERED = /^[\s│|]*([❯›>][ \u00a0]*)?(\d{1,2})\.[ \u00a0]+(.*\S)/;
const CURSOR_ROW = /^([\s│|]*)❯[ \u00a0]+(.*\S)/;

/**
 * The options of a dialog Claude draws in its terminal, for the "Claude is asking you something"
 * card (W3). Numbered lists (`❯ 1. Yes` / `2. No`) and plain selectors (`❯ No, exit` under a
 * question). Display only: the card answers by sending arrow keys + Enter as the user's own click,
 * so a misread label can never answer anything by itself. Null when no option list is visible.
 */
export function parseDialog(rows: ScreenRow[]): NativeDialogInfo | null {
  const input = findInput(rows);
  const text = rows.map((r) => r.text.replace(/[│|]\s*$/, '').replace(/\u00a0/g, ' '));
  const clean = (l: string) =>
    l
      .replace(/\s{2,}.*$/, '')
      .trim()
      .slice(0, 120);
  // Numbered: the lowest `1.` row, then 2., 3. … below it (wrapped/description rows in between).
  let first = -1;
  for (let i = text.length - 1; i >= 0; i -= 1) {
    const m = NUMBERED.exec(text[i] as string);
    if (m && m[2] === '1' && !isConversation(rows[i] as ScreenRow, i, input)) {
      first = i;
      break;
    }
  }
  const options: NativeDialogInfo['options'] = [];
  let top = first;
  if (first >= 0) {
    let want = 1;
    for (let i = first; i < text.length && i - first < 24; i += 1) {
      const m = NUMBERED.exec(text[i] as string);
      if (!m || Number(m[2]) !== want || isConversation(rows[i] as ScreenRow, i, input)) continue;
      options.push({
        n: want,
        label: clean(m[3] as string),
        selected: Boolean(m[1]?.includes('❯') || m[1]?.includes('›')),
      });
      want += 1;
    }
  } else {
    // Plain selector: the cursor row plus its neighbours at the same indent, up to a blank row.
    const c = text.findIndex((t, i) => CURSOR_ROW.test(t) && !isConversation(rows[i] as ScreenRow, i, input));
    if (c < 0) return null;
    const m = CURSOR_ROW.exec(text[c] as string) as RegExpExecArray;
    const col = (m[1] as string).length + 2;
    const at = (i: number) => {
      const t = text[i] ?? '';
      if (i === c) return clean(m[2] as string);
      if (!t.trim() || t.slice(0, col).trim() !== '' || t[col] === ' ') return null;
      return clean(t.slice(col));
    };
    let a = c;
    while (a > 0 && c - a < 8 && at(a - 1)) a -= 1;
    let b = c;
    while (b < text.length - 1 && b - c < 8 && at(b + 1)) b += 1;
    top = a;
    for (let i = a; i <= b; i += 1) options.push({ n: i - a + 1, label: at(i) as string, selected: i === c });
  }
  if (options.length < 2) return null;
  // Never guess the cursor position for a one-tap answer.
  if (options.filter((o) => o.selected).length !== 1) return null;
  // The question: the nearest non-empty row above the options, preferring one that asks.
  let title: string | null = null;
  for (let i = top - 1; i >= 0 && top - i <= 10; i -= 1) {
    const t = (text[i] as string).replace(/^[\s│|╭╰─]+/, '').trim();
    if (!t || /^─+$/.test(t)) continue;
    // A question may sit mid-row with its wrapped tail after it (real trust dialog).
    const q = t.lastIndexOf('?');
    if (q >= 0) {
      title = t.slice(0, q + 1).slice(-160);
      break;
    }
    title ??= t.slice(0, 160);
  }
  return { title, options };
}

export interface NativeDialogInfo {
  title: string | null;
  options: { n: number; label: string; selected: boolean }[];
}

interface InputBox {
  found: boolean;
  draft: string;
  /** First row of the box, and the row of its closing rule; -1 when there is none. */
  row: number;
  end: number;
  /** Its first row reads like a dialog's option (`❯ 1. …`): a draft, or no input box at all. */
  option: boolean;
}

/**
 * Finds the input box: the lowest prompt row (`> ` or `❯ `) with a horizontal rule just above it,
 * then collects rows until the closing rule. Only non-dim characters count as draft, so the dim
 * placeholder ("Try …") is not a draft. Border characters are ignored.
 */
function findInput(rows: ScreenRow[]): InputBox {
  for (let i = rows.length - 1; i > 0; i -= 1) {
    const row = rows[i] as ScreenRow;
    const m = PROMPT.exec(row.text);
    if (!m || !RULE.test((rows[i - 1] as ScreenRow).text)) continue;
    const end = rows.findIndex((r, j) => j > i && RULE.test(r.text));
    if (end < 0) continue;
    const parts: string[] = [];
    for (let j = i; j < end; j += 1) parts.push(visible(rows[j] as ScreenRow, j === i ? m[0].length : 0));
    const draft = parts
      .join('\n')
      .replace(/[│|]\s*$/gm, '')
      .replace(/\u00a0/g, ' ')
      .trim();
    return { found: true, draft, row: i, end, option: NUMBERED.test(row.text) };
  }
  return { found: false, draft: '', row: -1, end: -1, option: false };
}

function visible(row: ScreenRow, from: number): string {
  let s = '';
  // Claude's cursor sits on the placeholder's first letter, which is then reversed instead of dim.
  const cursor = row.inverse?.[from] && row.dim[from + 1];
  for (let k = cursor ? from + 1 : from; k < row.text.length; k += 1) s += row.dim[k] ? ' ' : row.text[k];
  return s;
}

/* ------------------------------------------------------------------ hook state (rule 1) + decision */

export type GateBlock =
  | 'exited'
  | 'not-ready'
  | 'permission-pending'
  | 'elicitation-pending'
  | 'dialog-tool'
  | 'screen-dialog'
  | 'screen-unknown'
  | 'draft'
  | 'typing'
  | 'busy';

export const BLOCK_MESSAGES: Record<GateBlock, string> = {
  exited: 'Claude has exited',
  'not-ready': 'Claude is still starting or waiting for your answer',
  'permission-pending': 'Claude is waiting for an approval: answer it first',
  'elicitation-pending': 'Answer Claude’s prompt first',
  'dialog-tool': 'Answer Claude’s question or review its plan first',
  'screen-dialog': 'Answer Claude’s prompt first',
  'screen-unknown': 'Can’t read Claude’s input box, so the prompt was not sent',
  draft: 'Clear the unsent draft in Claude’s input box before sending your message.',
  typing: 'Someone is typing in Claude’s terminal',
  busy: 'Another prompt is being delivered',
};

/** Tools whose terminal dialog no PermissionRequest announces (research §1 gaps). */
export const DIALOG_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);

export type GateErrorCode =
  | GateBlock
  | 'empty'
  | 'too-long'
  | 'unsafe'
  | 'not-confirmed'
  | 'dialog-after-paste';

export class GateError extends Error {
  readonly code: GateErrorCode;
  constructor(code: GateErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Hook-derived state the gate needs (rule 1). The backend feeds it from hook events; the gate
 * itself never trusts a single source: `check` also needs a readable, dialog-free screen.
 */
export class GateState {
  ready = false;
  exited = false;
  /** While reading images the prompt owns the paste, but a verified dialog can still take an answer. */
  injecting: boolean | 'reading-images' = false;
  lastKeyboardAt = 0;
  /** A verified dialog reply also needs a quiet period, but only real keys relinquish our paste. */
  keyboardRevision = 0;
  readonly permissions = new Set<string>();
  readonly elicitations = new Set<string>();
  /** tool_use_id → tool name, for AskUserQuestion / ExitPlanMode between Pre and PostToolUse. */
  readonly dialogTools = new Map<string, string>();
  /** A permission hook closed while Claude still owns the dialog. Keep blocking pasted prompts. */
  readonly #terminalDialogs = new Set<string>();

  readonly #dialogChanged: (() => void) | undefined;

  constructor(dialogChanged?: () => void) {
    this.#dialogChanged = dialogChanged;
  }

  get needsTerminal(): boolean {
    return this.#terminalDialogs.size > 0;
  }

  hookClosed(id: string): void {
    if (!this.dialogTools.has(id)) return;
    this.#terminalDialogs.add(id);
    this.#dialogChanged?.();
  }

  finishDialog(id: string): void {
    this.dialogTools.delete(id);
    if (this.#terminalDialogs.delete(id)) this.#dialogChanged?.();
  }

  /** Rule 1 + 4. `phase: 'enter'` is the re-check before Enter, when our own paste is the draft. */
  check(screen: ScreenState, now: number, phase: 'paste' | 'enter' = 'paste'): GateBlock | null {
    if (this.exited) return 'exited';
    if (!this.ready) return 'not-ready';
    if (phase === 'paste' && this.injecting) return 'busy';
    if (this.permissions.size > 0) return 'permission-pending';
    if (this.elicitations.size > 0) return 'elicitation-pending';
    if (this.dialogTools.size > 0) return 'dialog-tool';
    if (screen.dialog) return 'screen-dialog';
    if (!screen.input.found) return 'screen-unknown';
    if (phase === 'paste' && screen.input.draft) return 'draft';
    if (now - this.lastKeyboardAt < TYPING_QUIET_MS) return 'typing';
    return null;
  }

  /** A turn ended or the session restarted: nothing can still be pending in the terminal. */
  clearDialogs(): void {
    this.permissions.clear();
    this.elicitations.clear();
    this.dialogTools.clear();
    if (this.needsTerminal) {
      this.#terminalDialogs.clear();
      this.#dialogChanged?.();
    }
  }
}

/* ------------------------------------------------------------------ rule 5 */

/** Whitespace-insensitive compare used to match our paste against the UserPromptSubmit prompt. */
export function promptMatches(sent: string, hookPrompt: string): boolean {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  const a = norm(sent);
  const raw = norm(hookPrompt);
  if (!a || !raw) return false;
  if (a === raw) return true;
  const b = raw.startsWith(LONG_PASTE_LEAD) ? raw.slice(LONG_PASTE_LEAD.length) : raw;
  if (b === a) return true;
  // A collapsed paste must have our typed lead and be the entire remainder.
  const collapsed = (s: string) =>
    raw !== b && /^\[Pasted text #\d+(?: \+\d+ lines?)?\]$/.test(s) && !!planInjection(sent).lead;
  if (!hasImages(sent)) return collapsed(b);
  const tokens = b.match(/^(?:\[Image #\d+\]\s*)+/)?.[0];
  const paths = sent.match(IMAGE_PATHS)?.[0].trim().split('\n').slice(1);
  if (!tokens || !paths || tokens.split('[').length - 1 !== paths.length) return false;
  const rest = norm(b.slice(tokens.length));
  if (rest === norm(sent.replace(IMAGE_PATHS, '$1'))) return true;
  const label = paths.length === 1 ? ' Attached image:' : ' Attached images:';
  return collapsed(rest.endsWith(label) ? rest.slice(0, -label.length) : rest);
}
