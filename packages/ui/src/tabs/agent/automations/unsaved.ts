import { APP_NAME, type Automation } from '@aieditor/shared';
import { readPref, writePref } from '../../../design/index.ts';
import type { Draft } from './model.ts';

/** Text the user left in an editor to do something else, such as connecting an integration in a chat. */
export interface Unsaved {
  draft: Draft;
  /** The automation as it was when the editing began; none for a new one. */
  base?: Automation | undefined;
}

let kept: Unsaved | undefined;
export const keptDraft = () => kept;
export function keepDraft(unsaved: Unsaved | undefined) {
  kept = unsaved;
}

/** The opening after the first automation plays once per person. */
const OPENING_KEY = `${APP_NAME}.automations.opening`;
export const openingSeen = () => readPref(OPENING_KEY, false, (raw) => raw === '1');
export function markOpeningSeen() {
  if (!openingSeen()) writePref(OPENING_KEY, 1);
}
