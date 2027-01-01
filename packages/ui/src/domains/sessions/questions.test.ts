import type { AskQuestion } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import {
  answerOf,
  answerSummary,
  buildAnswers,
  displayLabel,
  emptyDraft,
  emptyDrafts,
  isRecommended,
  nextOpen,
  pickOption,
  questionTab,
  toggleOther,
  typeOther,
} from './questions.ts';

const lib: AskQuestion = {
  question: 'Which library?',
  header: 'Library',
  options: [
    { label: 'date-fns (Recommended)', description: 'Small' },
    { label: 'dayjs', description: 'Moment-like' },
  ],
  multiSelect: false,
};
const feats: AskQuestion = {
  question: 'Which features?',
  options: [{ label: 'Timezones' }, { label: 'Locales' }, { label: 'Calendars' }],
  multiSelect: true,
};

describe('AskUserQuestion drafts', () => {
  it('single select: an option replaces the pick and leaves Other', () => {
    let d = pickOption(lib, emptyDraft(), 'dayjs');
    expect(answerOf(lib, d)).toBe('dayjs');
    d = typeOther(lib, d, 'luxon');
    expect(d.picked).toEqual([]);
    expect(answerOf(lib, d)).toBe('luxon');
    d = pickOption(lib, d, 'date-fns (Recommended)');
    expect(answerOf(lib, d)).toBe('date-fns (Recommended)');
    // Back to Other: the typed text is kept; Other without text is no answer yet.
    expect(answerOf(lib, toggleOther(lib, d))).toBe('luxon');
    expect(answerOf(lib, toggleOther(lib, emptyDraft()))).toBeUndefined();
  });

  it('multi-select: toggles, option order, own text last, joined with ", "', () => {
    let d = pickOption(feats, emptyDraft(), 'Locales');
    d = pickOption(feats, d, 'Timezones');
    d = typeOther(feats, d, '  ISO weeks ');
    expect(answerOf(feats, d)).toBe('Timezones, Locales, ISO weeks');
    d = toggleOther(feats, d);
    d = pickOption(feats, d, 'Locales');
    expect(answerOf(feats, d)).toBe('Timezones');
    expect(answerOf(feats, pickOption(feats, d, 'Timezones'))).toBeUndefined();
  });

  it('answers only when every question has one; nextOpen finds the gaps', () => {
    const qs = [lib, feats];
    const ds = emptyDrafts(qs);
    expect(buildAnswers(qs, ds)).toBeNull();
    expect(nextOpen(qs, ds, 0)).toBe(1);
    ds[0] = pickOption(lib, ds[0] ?? emptyDraft(), 'dayjs');
    expect(buildAnswers(qs, ds)).toBeNull();
    expect(nextOpen(qs, ds, 0)).toBe(1);
    expect(nextOpen(qs, ds, 1)).toBe(1);
    ds[1] = pickOption(feats, ds[1] ?? emptyDraft(), 'Calendars');
    expect(nextOpen(qs, ds, 0)).toBe(-1);
    expect(buildAnswers(qs, ds)).toEqual({ 'Which library?': 'dayjs', 'Which features?': 'Calendars' });
  });

  it('reviews earlier answers without changing later picks or stripping custom text', () => {
    const drafts = [
      pickOption(lib, emptyDraft(), 'date-fns (Recommended)'),
      typeOther(feats, pickOption(feats, emptyDraft(), 'Locales'), 'ISO (Recommended)'),
    ];
    expect(answerSummary(lib, drafts[0] ?? emptyDraft())).toBe('date-fns');
    expect(answerOf(lib, drafts[0] ?? emptyDraft())).toBe('date-fns (Recommended)');
    drafts[0] = typeOther(lib, drafts[0] ?? emptyDraft(), 'luxon');
    expect(answerSummary(feats, drafts[1] ?? emptyDraft())).toBe('Locales, ISO (Recommended)');
    expect(buildAnswers([lib, feats], drafts)).toEqual({
      'Which library?': 'luxon',
      'Which features?': 'Locales, ISO (Recommended)',
    });
  });

  it('recommended marker, display label and tab names', () => {
    expect(isRecommended('date-fns (Recommended)')).toBe(true);
    expect(isRecommended('dayjs')).toBe(false);
    expect(displayLabel('date-fns (Recommended)')).toBe('date-fns');
    expect(questionTab(lib, 0)).toBe('Library');
    expect(questionTab(feats, 1)).toBe('Q2');
  });
});
