import { DEFAULT_PROMPTS, PROMPT_TEXT_MAX } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { promptEdit } from './prompts.ts';

describe('prompt editor', () => {
  const original = DEFAULT_PROMPTS.taskOffer;
  const disabled = { ...original, enabled: false };
  const edited = { ...original, text: 'Ask about tracking.' };

  it('saves text edits and can restore default text while the prompt is disabled', () => {
    expect(promptEdit(original, original, edited.text).canSave).toBe(true);
    const disabledCustom = { ...edited, enabled: false };
    expect(promptEdit(disabledCustom, disabledCustom, original.text).canSave).toBe(true);
    expect(promptEdit(disabled, disabled, disabled.text)).toEqual({ problem: '', canSave: false });
  });

  it('explains why stale drafts and invalid text cannot be saved', () => {
    for (const saved of [disabled, edited]) {
      expect(promptEdit(original, saved, 'A new draft')).toMatchObject({
        canSave: false,
        problem: expect.stringContaining('changed'),
      });
    }
    for (const text of [' \n', 'x'.repeat(PROMPT_TEXT_MAX + 1), 'hello\0world']) {
      expect(promptEdit(original, original, text)).toMatchObject({
        canSave: false,
        problem: expect.stringMatching(/./),
      });
    }
  });
});
