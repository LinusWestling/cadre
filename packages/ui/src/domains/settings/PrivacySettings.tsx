import { useAction } from '../../api/action.ts';
import { Toggle } from '../../design/controls.tsx';
import { SettingsGroup, SettingsRow } from '../../design/layout.tsx';
import { CrashReportSettings } from './CrashReports.tsx';
import { useSettings } from './data.ts';

export const ANALYTICS_TITLE = 'Send analytics data';

export function PrivacySettings() {
  const { settings, save } = useSettings();
  const [changeAnalytics, saving] = useAction((shareAnalytics: boolean) => save({ shareAnalytics }));
  return (
    <>
      <CrashReportSettings />
      <SettingsGroup title="Analytics">
        <SettingsRow label={ANALYTICS_TITLE}>
          <Toggle
            label={ANALYTICS_TITLE}
            on={settings?.shareAnalytics ?? false}
            disabled={!settings || saving}
            onChange={(on) => void changeAnalytics(on)}
          />
        </SettingsRow>
      </SettingsGroup>
    </>
  );
}
