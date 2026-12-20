import { APP_NAME, HUB_LIMITS, PROVIDER_IDS, PROVIDERS } from '@aieditor/shared';
import { useState } from 'react';
import { Toggle } from '../../design/controls.tsx';
import { Disclosure, SettingsGroup } from '../../design/layout.tsx';
import { useSettings } from '../../domains/settings/data.ts';
import { type LimitField, limitOptions } from './limitOptions.ts';

function NumberLimit({
  label,
  value,
  max,
  save,
}: {
  label: string;
  value: number | undefined;
  max: number;
  save: (value: number | null) => Promise<boolean>;
}) {
  return (
    <label className="row wrap">
      <span className="sm grow">{label}</span>
      <input
        key={value}
        className="in settings-limit"
        type="number"
        min={1}
        max={max}
        step={1}
        required={value !== undefined && max !== Number.MAX_SAFE_INTEGER}
        defaultValue={value}
        placeholder={max === Number.MAX_SAFE_INTEGER ? 'Unlimited' : undefined}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        onBlur={async (e) => {
          const field = e.currentTarget;
          if (!field.checkValidity()) {
            field.reportValidity();
            return;
          }
          const next = field.value === '' ? null : field.valueAsNumber;
          if (next !== (value ?? null) && !(await save(next))) field.value = value?.toString() ?? '';
        }}
      />
    </label>
  );
}

export function LimitsSettings() {
  const { settings, patch } = useSettings();
  const [recovery, setRecovery] = useState(false);
  const [providers, setProviders] = useState(false);
  const [children, setChildren] = useState(false);
  if (!settings) return <div className="t3">Loading…</div>;

  const selectLimit = (field: LimitField, label: string, hint: string, testId?: string) => (
    <label className="settings-row">
      <span className="stack grow gap-1">
        <b>{label}</b>
        <span className="t3 xs">{hint}</span>
      </span>
      <select
        className="in"
        aria-label={label}
        data-testid={testId}
        value={settings[field]}
        onChange={(e) => void patch({ [field]: Number(e.currentTarget.value) })}
      >
        {limitOptions(field, settings[field]).map(({ value, label }) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <>
      <SettingsGroup title="Usage & recovery">
        {selectLimit('usageWarnPct', 'Warn at provider usage', 'Shown in the bottom usage strip.')}
        <div className="settings-row" data-testid="auto-resume-parents">
          <div className="stack grow gap-1">
            <b>Resume after a limit reset</b>
            <span className="t3 xs">
              Parent sessions resume two minutes after reset while {APP_NAME} is open.
            </span>
          </div>
          <Toggle
            on={settings.autoResumeParents}
            onChange={(on) => void patch({ autoResumeParents: on })}
            label="Resume after a limit reset"
          />
        </div>
      </SettingsGroup>
      <SettingsGroup title="Process memory">
        {selectLimit('idleSleepMin', 'Close idle agents', 'Keep the chat available.', 'idle-sleep')}
        {selectLimit('memoryLimitMb', 'Memory limit per agent', 'Includes child processes.', 'memory-limit')}
        {selectLimit(
          'memoryStopMb',
          'Stop a working agent',
          'Restart with the same conversation.',
          'memory-stop',
        )}
        <Disclosure label="How memory recovery works" open={recovery} onToggle={() => setRecovery(!recovery)}>
          <p className="m0 t3 xs">
            After three stops within an hour the agent waits for you. System memory pressure can restart the
            largest working agent even if you choose Never.
          </p>
          <p className="m0 t3 xs">
            When an idle agent closes, your next message resumes the chat. An idle agent over its memory limit
            restarts. At twice that limit, {APP_NAME} asks a working agent to free memory and stops processes
            it left behind.
          </p>
        </Disclosure>
      </SettingsGroup>
      <SettingsGroup title="Concurrency">
        <Disclosure
          label="Concurrent sessions by provider"
          open={providers}
          onToggle={() => setProviders(!providers)}
        >
          {PROVIDER_IDS.map((provider) => (
            <NumberLimit
              key={provider}
              label={PROVIDERS[provider].label}
              value={settings.providerConcurrency[provider]}
              max={Number.MAX_SAFE_INTEGER}
              save={(value) => patch({ providerConcurrency: { [provider]: value } })}
            />
          ))}
          <p className="m0 t3 xs">
            Each cap counts sessions and sub-agents across its provider’s backends. Blank means unlimited.
          </p>
        </Disclosure>
        <Disclosure label="Sub-agent limits" open={children} onToggle={() => setChildren(!children)}>
          {(
            [
              ['maxActive', 'Across all sessions'],
              ['maxRunningChildren', 'At once per parent'],
              ['maxRunningTotal', 'Per session tree'],
              ['maxDepth', 'Nesting levels'],
            ] as const
          ).map(([field, label]) => (
            <NumberLimit
              key={field}
              label={label}
              value={settings.hub[field]}
              max={HUB_LIMITS[field]}
              save={(value) => patch({ hub: { [field]: value } })}
            />
          ))}
          <p className="m0 t3 xs">
            Active work can finish after you lower a cap. Archive finished sessions to free slots.
          </p>
        </Disclosure>
      </SettingsGroup>
    </>
  );
}
