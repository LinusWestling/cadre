import { DEFAULT_PROMPTS, PROMPT_TEXT_MAX } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { promptEdit } from './prompts.ts';

describe('prompt editor', () => {
  const original = DEFAULT_PROMPTS.taskOffer;
  const disabled = { ...original, enabled: false };
  const edited = { ...original, text: 'Ask about tracking.' };

  it('can save an edit, toggle or full restore, and skips unchanged drafts', () => {
    expect(promptEdit(original, original, edited).canSave).toBe(true);
    expect(promptEdit(original, original, disabled).canSave).toBe(true);
    expect(promptEdit(disabled, disabled, original).canSave).toBe(true);
    expect(promptEdit(original, original, original)).toEqual({ problem: '', canSave: false });
  });

  it('explains why stale drafts and invalid text cannot be saved', () => {
    for (const saved of [disabled, edited]) {
      expect(promptEdit(original, saved, { ...edited, text: 'A new draft' })).toMatchObject({
        canSave: false,
        problem: expect.stringContaining('changed'),
      });
    }
    for (const text of [' \n', 'x'.repeat(PROMPT_TEXT_MAX + 1), 'hello\0world']) {
      expect(promptEdit(original, original, { ...original, text })).toMatchObject({
        canSave: false,
        problem: expect.stringMatching(/./),
      });
    }
  });
});
