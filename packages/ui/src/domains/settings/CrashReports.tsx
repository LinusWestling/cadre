import { useState, useSyncExternalStore } from 'react';
import { useAction } from '../../api/action.ts';
import { Toggle } from '../../design/controls.tsx';
import { SettingsGroup, SettingsRow } from '../../design/layout.tsx';
import { desktop } from '../../state/desktop.ts';

export const CRASH_REPORT_TITLE = 'Send crash reports';
export const CRASH_REPORT_DETAIL =
  'Helps fix bugs. Never includes your chats, code, file names or folder paths.';

let choice = desktop?.crashReportChoice;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const read = () => choice;
export const useCrashReportChoice = () => useSyncExternalStore(subscribe, read);

function updateChoice(next: boolean) {
  choice = next;
  for (const listener of listeners) listener();
}

export async function saveCrashReportChoice(next: boolean) {
  if (!desktop?.saveCrashReportChoice) throw new Error('Crash reporting is unavailable.');
  if (choice === true && !next) updateChoice(false);
  await desktop.saveCrashReportChoice(next);
  updateChoice(next);
}

function useSaveChoice() {
  return useAction(saveCrashReportChoice);
}

export function useCrashReportQuestion() {
  const [enabled, setEnabled] = useState(true);
  const [save, busy] = useSaveChoice();
  return {
    toggle: <Toggle on={enabled} onChange={setEnabled} label={CRASH_REPORT_TITLE} disabled={busy} />,
    continueButton: (
      <button type="button" className="btn pri" disabled={busy} onClick={() => void save(enabled)}>
        Continue
      </button>
    ),
    busy,
  };
}

export function CrashReportSettings() {
  const saved = useCrashReportChoice();
  const question = useCrashReportQuestion();
  const [save, busy] = useSaveChoice();
  if (saved === undefined) return null;
  return (
    <SettingsGroup title="Crash reports">
      <SettingsRow label={CRASH_REPORT_TITLE} hint={CRASH_REPORT_DETAIL}>
        {saved === null ? (
          question.toggle
        ) : (
          <Toggle on={saved} onChange={(on) => void save(on)} label={CRASH_REPORT_TITLE} disabled={busy} />
        )}
      </SettingsRow>
      {saved === null && <div className="settings-block">{question.continueButton}</div>}
    </SettingsGroup>
  );
}
