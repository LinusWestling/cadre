import { useLayoutEffect, useRef } from 'react';
import { Toggle } from '../../design/controls.tsx';
import { Pane } from '../../design/Pane.tsx';
import { CRASH_REPORT_TITLE } from '../../domains/settings/CrashReports.tsx';
import { ANALYTICS_TITLE } from '../../domains/settings/PrivacySettings.tsx';
import { SetupSteps } from './SetupSteps.tsx';

export function SharingStep({
  active,
  crash,
  analytics,
  onCrash,
  onAnalytics,
  onBack,
  onNext,
  busy,
  error,
}: {
  active: boolean;
  crash: boolean | undefined;
  analytics: boolean;
  onCrash: (value: boolean) => void;
  onAnalytics: (value: boolean) => void;
  onBack: () => void;
  onNext: () => void;
  busy: boolean;
  error: string;
}) {
  const section = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (active) section.current?.focus({ preventScroll: true });
  }, [active]);
  return (
    <div className="setup-step">
      <SetupSteps step={3} />
      <Pane
        as="section"
        className="setup-project setup-sharing"
        aria-label="Sharing"
        tabIndex={-1}
        data-setup-focus
        ref={section}
      >
        <div className="setup-project-content">
          <div className="setup-sharing-choices">
            {crash !== undefined && (
              <Toggle label={CRASH_REPORT_TITLE} on={crash} onChange={onCrash} disabled={busy} showLabel />
            )}
            <Toggle label={ANALYTICS_TITLE} on={analytics} onChange={onAnalytics} disabled={busy} showLabel />
          </div>
          <small className="t3">All shared data is anonymous</small>
          {error && (
            <span className="bad-t sm" role="alert">
              {error}
            </span>
          )}
          <footer className="setup-agent-footer">
            <button type="button" className="btn lg ghost" disabled={busy} onClick={onBack}>
              Back
            </button>
            <button
              type="button"
              className="btn lg pri"
              disabled={busy}
              onClick={onNext}
              data-testid="ob-sharing-next"
            >
              Next
            </button>
          </footer>
        </div>
      </Pane>
    </div>
  );
}
