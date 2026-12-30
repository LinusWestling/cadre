import { Toggle } from '../../design/controls.tsx';
import { useAutomations } from './data.ts';

/** This grant is shared by all schedules, independent of Plan imports and GitHub sign-in. */
export function GitHubIssueSwitch() {
  const { access, busy, loading, error, setAccess } = useAutomations();
  if (loading || error) return <span className="t2 sm">{loading ? 'Checking access…' : 'Unavailable'}</span>;
  return (
    <Toggle
      label="Allow GitHub issue reads for all automations"
      on={access.github}
      disabled={busy}
      onChange={(enabled) => void setAccess({ service: 'github', enabled })}
    />
  );
}
