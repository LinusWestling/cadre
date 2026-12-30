import { Toggle } from '../../design/controls.tsx';

/**
 * This grant is shared by all schedules, independent of Plan imports and GitHub sign-in.
 * The screen that reads the automations data passes it in, so one write is busy everywhere the grant is shown.
 */
export function GitHubIssueSwitch({
  granted,
  busy,
  onChange,
}: {
  /** Undefined during the first load, null if it failed. */
  granted: boolean | null | undefined;
  busy: boolean;
  onChange: (enabled: boolean) => void;
}) {
  if (granted == null)
    return <span className="t2 sm">{granted === null ? 'Unavailable' : 'Checking access…'}</span>;
  return (
    <Toggle
      label="Allow GitHub issue reads for all automations"
      on={granted}
      disabled={busy}
      onChange={onChange}
    />
  );
}
