import { useSavedSwitch } from '../../api/savedSwitch.ts';
import { SwitchFailed, Toggle } from '../../design/controls.tsx';
import { SettingsRow } from '../../design/layout.tsx';
import { useApp } from '../../state/app.tsx';
import { useSettings } from './data.ts';

/**
 * The D39 opt-in: let orchestrating sessions start Kimi and answer its permission requests. Off until the
 * user switches it on. One saved setting (hub.kimiAgentApproval), shown in Settings → Approvals and in the iPhone app, kept in sync by `settings.changed`.
 */
export function KimiAgentApproval() {
  const { api } = useApp();
  const { settings } = useSettings();
  const saved = settings?.hub.kimiAgentApproval === true;
  const { on, flip, failed } = useSavedSwitch('hub.kimiAgentApproval', saved, (enabled) =>
    api.call('hub.kimiAgentApproval.set', { enabled }),
  );
  return (
    <SettingsRow
      label="Let agents approve Kimi"
      hint={
        <>
          Agents can start Kimi and approve its requests without asking, which risks suspension under Kimi’s
          personal-use terms.
          <SwitchFailed failed={failed} />
        </>
      }
      testId="kimi-agent-approval"
    >
      <Toggle on={on} onChange={flip} label="Let agents approve Kimi" disabled={!settings} />
    </SettingsRow>
  );
}
