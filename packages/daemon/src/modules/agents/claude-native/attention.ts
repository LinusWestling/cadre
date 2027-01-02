import { randomUUID } from 'node:crypto';
import {
  flaggedPromptChoices,
  folderTrustChoices,
  type NativeAttention,
  type NativeDialog,
  type ParsedParams,
} from '@aieditor/shared';
import { RpcFailure } from '../../../core/errors.ts';
import {
  analyzeScreen,
  dialogRows,
  type GateState,
  PASTE_END,
  PASTE_START,
  parseDialog,
  type ScreenState,
  showsWork,
} from './gate.ts';
import type { HeadlessScreen } from './screen.ts';

const KEYS = {
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  tab: '\t',
  space: ' ',
  backspace: '\x7f',
  enter: '\r',
  escape: '\x1b',
};

const RETURNED_DRAFT_WAIT_MS = 5_000;
type DialogAction = ParsedParams<'native.answer'>['action'];

export interface AttentionSource {
  screen: HeadlessScreen;
  gate: GateState;
  /** Everything but the dialog, read once the screen has caught up. */
  facts(): Omit<NativeAttention, 'dialog'>;
  closed(): boolean;
  /** `native.attention`: only on a change. */
  emit?: (a: NativeAttention) => void;
}

/** A terminal dialog to answer, a queued message, or a transcript that cannot be followed (`native.attention`). */
export class AttentionFeed {
  readonly #src: AttentionSource;
  #key = 'null';
  #reply: { id: string; snapshot: string; answered?: boolean } | null = null;
  #lastPrompt = '';
  #returned: { expected: string; before: string; until: number; id?: string; discarding?: boolean } | null =
    null;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(src: AttentionSource) {
    this.#src = src;
  }

  async read(): Promise<NativeAttention> {
    await this.#src.screen.flushed();
    const { screen, gate } = this.#src;
    const rows = screen.rows();
    const st = analyzeScreen(rows);
    // The daemon's own paste briefly looks like an unsent draft. Recheck after it releases the PTY.
    if (gate.injecting && st.input.draft) this.schedule();
    const dialog = this.#dialog(rows, st);
    const now = Date.now();
    const blockedDraft = !this.#src.closed() && gate.check(st, now) === 'draft';
    const returnedDraft = this.#returnedDraft(st, dialog, now, blockedDraft, rows);
    return {
      ...this.#src.facts(),
      dialog,
      ...(blockedDraft ? { blockedDraft } : {}),
      ...(returnedDraft ? { returnedDraft } : {}),
    };
  }

  #dialog(rows = this.#src.screen.rows(), st = analyzeScreen(rows)): NativeDialog | null {
    const { gate } = this.#src;
    // A timed-out question or an MCP elicitation can have multiple pages. Show one
    // step at a time and never guess a sequence of answers from the original card.
    const manual = gate.needsTerminal || gate.elicitations.size > 0;
    const hooked = gate.permissions.size > 0 || gate.dialogTools.size > 0;
    if (this.#src.closed() || gate.exited || (!manual && (!st.dialog || hooked))) {
      this.#reply = null;
      return null;
    }
    const visible = dialogRows(rows);
    const context = visible
      .map((r) => r.text)
      .join('\n')
      .trimEnd()
      .slice(-8000);
    const parsed = manual ? null : parseDialog(visible);
    const dialog = parsed ?? { title: null, options: [] };
    // A live permission must use its own card. Never send input to the chat box,
    // even if a hook is late or the conversation contains dialog-like text.
    const writing = gate.injecting === true;
    if (writing) this.schedule(); // Recheck when prompt delivery releases the keyboard.
    if (!context || st.input.found || writing || gate.permissions.size) {
      this.#reply = null;
      return dialog;
    }
    const snapshot = JSON.stringify([manual, dialog, visible.map((r) => [r.text, r.inverse, r.bg])]);
    if (this.#reply?.snapshot !== snapshot) this.#reply = { id: randomUUID(), snapshot };
    return { ...dialog, reply: { id: this.#reply.id, context } };
  }

  invalidate(): void {
    this.#reply = null;
    this.schedule();
  }

  /** A submission, new process, or terminal keystroke takes ownership away from recovery. */
  resetDraft(prompt = ''): void {
    this.#lastPrompt = prompt.replace(/\u00a0/g, ' ').trim();
    this.#returned = null;
    this.invalidate();
  }

  #returnedDraft(
    st: ScreenState,
    dialog: NativeDialog | null,
    now: number,
    blockedDraft: boolean,
    rows: ReturnType<HeadlessScreen['rows']>,
  ) {
    const candidate = this.#returned;
    if (!candidate) return;
    const { gate } = this.#src;
    if (
      blockedDraft &&
      // Claude can wrap a line at a space. Verify the whole message, then pin the exact screen text.
      (st.input.draft === candidate.expected ||
        (!candidate.id && st.input.draft.replace(/\s+/g, ' ') === candidate.expected.replace(/\s+/g, ' '))) &&
      !showsWork(rows) &&
      (candidate.id || now < candidate.until)
    ) {
      candidate.expected = st.input.draft;
      candidate.id ??= randomUUID();
      return { id: candidate.id };
    }
    // Let the answered dialog repaint. A different dialog, draft, or an already-observed draft disappearing ends recovery.
    if (
      candidate.id ||
      now >= candidate.until ||
      this.#src.closed() ||
      gate.exited ||
      gate.permissions.size ||
      gate.dialogTools.size ||
      gate.elicitations.size ||
      st.input.draft ||
      (dialog && dialog.reply?.context !== candidate.before)
    )
      this.#returned = null;
  }

  consumeReturnedDraft(id: string): void {
    const rows = this.#src.screen.rows();
    const st = analyzeScreen(rows);
    const now = Date.now();
    const blockedDraft = !this.#src.closed() && this.#src.gate.check(st, now) === 'draft';
    const current = this.#returnedDraft(st, this.#dialog(rows, st), now, blockedDraft, rows);
    const candidate = this.#returned;
    if (current?.id !== id || !candidate || candidate.discarding) {
      this.schedule();
      throw new RpcFailure('conflict', 'Claude’s draft changed. Check the latest prompt.');
    }
    candidate.discarding = true;
  }

  finishDiscard(id: string): void {
    if (this.#returned?.id === id) this.#returned = null;
    this.emit();
  }

  /** Called after flushing xterm. Check, consume and write in the same synchronous turn. */
  consume(id: string, action: Exclude<DialogAction, { discardReturnedDraft: true }>) {
    const d = this.#dialog();
    if (d?.reply?.id !== id || this.#reply?.answered) {
      this.schedule();
      throw new RpcFailure('conflict', 'Claude’s question changed. Check the latest prompt.');
    }
    let data: string;
    if ('option' in action) {
      const from = d.options.find((o) => o.selected)?.n;
      if (!from || !d.options.some((o) => o.n === action.option))
        throw new RpcFailure('bad_request', 'This option is unavailable');
      const delta = action.option - from;
      data = (delta > 0 ? KEYS.down : KEYS.up).repeat(Math.abs(delta)) + KEYS.enter;
    } else if ('text' in action) {
      // A single letter or digit can be a shortcut. Paste longer text without Enter.
      data = /^[a-z0-9]$/i.test(action.text) ? action.text : PASTE_START + action.text + PASTE_END;
    } else data = KEYS[action.key];
    const chosen =
      'option' in action
        ? action.option
        : 'key' in action && action.key === 'enter'
          ? d.options.find((o) => o.selected)?.n
          : undefined;
    const choices = flaggedPromptChoices(d);
    this.#returned = null;
    if (choices && (chosen === choices.edit || chosen === choices.switchModel) && this.#reply) {
      if (chosen === choices.edit && this.#lastPrompt) {
        this.#returned = {
          expected: this.#lastPrompt,
          before: d.reply.context,
          until: Date.now() + RETURNED_DRAFT_WAIT_MS,
        };
      }
      this.#lastPrompt = '';
      this.#reply.answered = true;
      this.schedule();
    } else this.invalidate();
    const declined = 'option' in action && folderTrustChoices(d)?.exit === action.option;
    return { data, declined, editing: !!choices && chosen === choices.edit };
  }

  /** The screen changed: re-read shortly. */
  schedule(): void {
    if (this.#timer || this.#src.closed()) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.emit();
    }, 150);
  }

  emit(): void {
    if (!this.#src.emit || this.#src.closed()) return;
    void this.read().then((a) => {
      const key = JSON.stringify([a.dialog, a.queued, a.transcript, a.blockedDraft, a.returnedDraft]);
      if (key === this.#key || this.#src.closed()) return;
      this.#key = key;
      this.#src.emit?.(a);
    });
  }

  stop(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }
}
