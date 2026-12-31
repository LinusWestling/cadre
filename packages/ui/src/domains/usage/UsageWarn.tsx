import { useEffect, useState } from 'react';
import { useSavedSwitch } from '../../api/savedSwitch.ts';
import { Toggle } from '../../design/controls.tsx';
import { useEscape } from '../../design/hooks/useEscape.ts';
import { useSettings } from '../settings/data.ts';
import { warnLevel } from './inspector.ts';

/** The warning near a limit: shown at once and saved behind it, everywhere it colours something. */
export function useUsageWarn() {
  const { settings, save } = useSettings();
  const { on, flip, failed, lost } = useSavedSwitch(
    'usageWarn',
    // A daemon from before the switch has only the number.
    { usageWarn: settings?.usageWarn ?? true, usageWarnPct: settings?.usageWarnPct ?? 90 },
    save,
  );
  return {
    enabled: on.usageWarn,
    pct: on.usageWarnPct,
    /** The level to colour at; null when the warning is off. */
    level: on.usageWarn ? on.usageWarnPct : null,
    ready: !!settings,
    set: (change: Partial<typeof on>) => flip({ ...on, ...change }),
    retry: failed && lost ? () => flip(lost) : undefined,
  };
}

/** The switch and its number, where the bars they colour are. */
export function UsageWarn({ warn }: { warn: ReturnType<typeof useUsageWarn> }) {
  const { enabled, pct, ready, set, retry } = warn;
  const [text, setText] = useState(String(pct));
  useEffect(() => setText(String(pct)), [pct]);
  // Escape first takes the typing back. The next one closes the panel.
  useEscape(() => setText(String(pct)), text !== String(pct));
  const commit = (value: number | undefined) => {
    setText(String(value ?? pct));
    if (value !== undefined && value !== pct) set({ usageWarnPct: value });
  };
  return (
    <div className="usage-warn grow">
      <div className="row gap-2">
        <Toggle
          on={enabled}
          disabled={!ready}
          label="Warn near a limit"
          onChange={(on) => set({ usageWarn: on })}
          testId="usage-warn"
        />
        <label className="row gap-2">
          Warn at
          <span className="in usage-warn-pct" data-off={!enabled || undefined}>
            <input
              inputMode="numeric"
              maxLength={3}
              aria-label="Warn at percent used"
              value={text}
              disabled={!ready || !enabled}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setText(e.currentTarget.value.replace(/\D/g, ''))}
              onBlur={() => commit(warnLevel(text))}
              onKeyDown={(e) => {
                const step = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
                if (step) {
                  e.preventDefault();
                  commit(warnLevel(String((warnLevel(text) ?? pct) + step * (e.shiftKey ? 10 : 1))));
                } else if (e.key === 'Enter') {
                  commit(warnLevel(text));
                }
              }}
              data-testid="usage-warn-pct"
            />
            %
          </span>
        </label>
      </div>
      {retry && (
        <div className="usage-warn-failed xs" role="alert">
          Not saved
          <button type="button" className="btn sm ghost" onClick={retry}>
            Try again
          </button>
        </div>
      )}
    </div>
  );
}
