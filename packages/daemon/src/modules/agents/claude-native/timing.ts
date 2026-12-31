export interface NativeTiming {
  /** Wait after the paste before re-checking the screen and pressing Enter. */
  settleMs: number;
  /** How long Claude may take to read the images of a paste before Enter is pressed anyway. */
  imagesMs: number;
  /** How long UserPromptSubmit may take to confirm a delivered prompt (rule 5). */
  confirmMs: number;
  /** How long a `/command` gets before the screen decides (built-ins send no UserPromptSubmit). */
  commandConfirmMs: number;
  /** How long a prompt waits for the input box to be drawn when the screen is not readable yet. */
  screenWaitMs: number;
  /** How long a message stays queued behind Claude's startup/terminal dialogs before it fails. */
  queueMs: number;
  /** asyncRewake long-poll keep-alive. */
  rewakePollMs: number;
  /** After the last sub-agent stops: how long a queued restart waits (Claude often starts a turn on it). */
  relaunchGraceMs: number;
}

export const DEFAULT_TIMING: NativeTiming = {
  settleMs: 120,
  imagesMs: 10_000,
  confirmMs: 5000,
  commandConfirmMs: 1200,
  screenWaitMs: 3000,
  queueMs: 30 * 60_000,
  rewakePollMs: 50_000,
  relaunchGraceMs: 1500,
};
