import type { AskQuestion, QuestionAnswers } from '@aieditor/shared';

/**
 * The user's picks for one AskUserQuestion question (Claude Code's question card): option labels,
 * plus the "Other" free text Claude Code always offers. Single select: one label or the own text.
 */
export interface QuestionDraft {
  picked: string[];
  /** "Other" is chosen (its text counts only when not blank). */
  otherOn: boolean;
  other: string;
}

export const emptyDraft = (): QuestionDraft => ({ picked: [], otherOn: false, other: '' });

export const emptyDrafts = (qs: readonly AskQuestion[]): QuestionDraft[] => qs.map(emptyDraft);

const RECOMMENDED = /\s*\(recommended\)\s*$/i;

/** Claude marks its pick with a "(Recommended)" suffix on the label. */
export const isRecommended = (label: string): boolean => RECOMMENDED.test(label);

/** The label without the "(Recommended)" suffix (shown as a chip instead). The answer keeps the full label. */
export const displayLabel = (label: string): string => label.replace(RECOMMENDED, '');

/** Click an option: single select replaces the pick (and leaves "Other"), multi-select toggles it. */
export function pickOption(q: AskQuestion, d: QuestionDraft, label: string): QuestionDraft {
  if (!q.multiSelect) return { ...d, picked: [label], otherOn: false };
  const picked = d.picked.includes(label) ? d.picked.filter((l) => l !== label) : [...d.picked, label];
  return { ...d, picked };
}

/** Click "Other": single select makes it the answer; multi-select toggles it beside the options. */
export function toggleOther(q: AskQuestion, d: QuestionDraft): QuestionDraft {
  if (!q.multiSelect) return { ...d, picked: [], otherOn: true };
  return { ...d, otherOn: !d.otherOn };
}

/** Typing in "Other" chooses it (single select: instead of an option). */
export function typeOther(q: AskQuestion, d: QuestionDraft, text: string): QuestionDraft {
  return { ...d, other: text, otherOn: true, picked: q.multiSelect ? d.picked : [] };
}

/**
 * The answer Claude Code expects: the label, or the own text; multi-select: labels in option order,
 * then the own text, joined with ", ". Undefined while nothing is chosen.
 */
export function answerOf(q: AskQuestion, d: QuestionDraft): string | undefined {
  return answerText(q, d, false);
}

/** Keep original labels on the wire and custom text literal in both places. */
export function answerSummary(q: AskQuestion, d: QuestionDraft): string | undefined {
  return answerText(q, d, true);
}

function answerText(q: AskQuestion, d: QuestionDraft, summary: boolean) {
  const parts = q.options
    .filter((o) => d.picked.includes(o.label))
    .map((o) => (summary ? displayLabel(o.label) : o.label));
  const own = d.otherOn ? d.other.trim() : '';
  if (own) parts.push(own);
  return parts.length ? parts.join(', ') : undefined;
}

/** Question text → answer, once every question has one; otherwise null (Submit stays disabled). */
export function buildAnswers(
  qs: readonly AskQuestion[],
  ds: readonly QuestionDraft[],
): QuestionAnswers | null {
  const out: QuestionAnswers = {};
  for (const [i, q] of qs.entries()) {
    const a = answerOf(q, ds[i] ?? emptyDraft());
    if (!a) return null;
    out[q.question] = a;
  }
  return out;
}

/** The next question without an answer after `from` (wrapping), or -1 when all are answered. */
export function nextOpen(qs: readonly AskQuestion[], ds: readonly QuestionDraft[], from: number): number {
  for (let k = 1; k <= qs.length; k++) {
    const i = (from + k) % qs.length;
    const q = qs[i];
    if (q && !answerOf(q, ds[i] ?? emptyDraft())) return i;
  }
  return -1;
}

/** Tab label for a question: its header chip, else "Q1", "Q2"… */
export const questionTab = (q: AskQuestion, i: number): string => q.header?.trim() || `Q${i + 1}`;
