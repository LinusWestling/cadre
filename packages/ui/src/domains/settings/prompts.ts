import { type AssistantPrompt, PROMPT_TEXT_MAX } from '@aieditor/shared';

/** A user can still copy their draft if another window changes the saved text or toggles the prompt. */
export function promptEdit(initial: AssistantPrompt, saved: AssistantPrompt, draft: AssistantPrompt) {
  const dirty = draft.text !== initial.text || draft.enabled !== initial.enabled;
  let problem = '';
  if (saved.text !== initial.text || saved.enabled !== initial.enabled) {
    problem = 'This prompt changed. Reopen it to edit the latest version.';
  } else if (!draft.text.trim()) {
    problem = 'Enter a prompt or restore the default.';
  } else if (draft.text.length > PROMPT_TEXT_MAX) {
    problem = `Shorten the prompt to ${PROMPT_TEXT_MAX} characters.`;
  } else if (draft.text.includes('\0')) {
    problem = 'Remove the null character from the prompt.';
  }
  return { problem, canSave: dirty && !problem };
}
