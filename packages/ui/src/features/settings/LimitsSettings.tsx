import { APP_NAME, HUB_LIMITS, PROVIDER_IDS, PROVIDERS } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Toggle } from '../../design/controls.tsx';
import { Disclosure, SettingsGroup, SettingsRow } from '../../design/layout.tsx';
import { useSettings } from '../../domains/settings/data.ts';
import { desktop } from '../../state/desktop.ts';
import { type LimitField, limitOptions } from './limitOptions.ts';
import { SettingsReadStatus } from './SettingsReadStatus.tsx';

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
    <SettingsRow label={label} control>
      <input
        key={value}
        className="in"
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
    </SettingsRow>
  );
}

export function LimitsSettings() {
  const { settings, error: settingsError, reload: reloadSettings, patch } = useSettings();
  const [providers, setProviders] = useState(false);
  const [children, setChildren] = useState(false);
  const [saveArchive, savingArchive] = useAction((autoArchive: boolean) => patch({ hub: { autoArchive } }));
  const [saveFolder, savingFolder] = useAction(async (choose: boolean) => {
    const worktreeRoot = choose ? await desktop?.pickFolder('worktrees') : 'sibling';
    if (worktreeRoot && worktreeRoot !== settings?.worktreeRoot) await patch({ worktreeRoot });
  });
  if (!settings) return <SettingsReadStatus error={settingsError} reload={reloadSettings} />;

  const selectLimit = (field: LimitField, label: string, hint: string | undefined, testId?: string) => (
    <SettingsRow label={label} hint={hint} control>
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
    </SettingsRow>
  );

  return (
    <>
      <SettingsGroup title="Usage & recovery">
        <SettingsRow
          label="Resume after a limit reset"
          hint={`Not sub-agents. ${APP_NAME} has to be open.`}
          testId="auto-resume-parents"
        >
          <Toggle
            on={settings.autoResumeParents}
            onChange={(on) => void patch({ autoResumeParents: on })}
            label="Resume after a limit reset"
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title="Process memory">
        {selectLimit('idleSleepMin', 'Close idle agents', undefined, 'idle-sleep')}
        {selectLimit(
          'memoryLimitMb',
          'Memory limit per agent',
          'Closes idle agents above this limit. May warn working agents at twice the limit.',
          'memory-limit',
        )}
        {selectLimit(
          'memoryStopMb',
          'Restart working agents',
          'Critical memory pressure can restart agents unless all three limits are off.',
          'memory-stop',
        )}
      </SettingsGroup>
      <SettingsGroup title="Worktrees">
        <SettingsRow
          label="Location"
          hint={
            settings.worktreeRoot === 'sibling' ? (
              'Beside each repository'
            ) : (
              <span className="stack">
                <span className="ell" title={settings.worktreeRoot}>
                  {settings.worktreeRoot}
                </span>
              </span>
            )
          }
        >
          {desktop?.pickFolder && (
            <button
              type="button"
              className="btn sm"
              disabled={savingFolder}
              aria-label="Choose worktree folder"
              onClick={() => void saveFolder(true)}
            >
              Choose
            </button>
          )}
          {settings.worktreeRoot !== 'sibling' && (
            <button
              type="button"
              className="btn sm"
              disabled={savingFolder}
              aria-label="Reset worktree folder"
              onClick={() => void saveFolder(false)}
            >
              Reset
            </button>
          )}
        </SettingsRow>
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
          <p className="m0 t3 xs">Includes sub-agents and all connection types.</p>
        </Disclosure>
        <Disclosure label="Sub-agent limits" open={children} onToggle={() => setChildren(!children)}>
          <SettingsRow label="Archive finished sub-agents" hint="Also asks the parent about idle ones.">
            <Toggle
              label="Archive finished sub-agents"
              on={settings.hub.autoArchive}
              disabled={savingArchive}
              onChange={(on) => void saveArchive(on)}
            />
          </SettingsRow>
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
            Lowering a cap lets active work finish. Archiving finished sub-agents can free slots.
          </p>
        </Disclosure>
      </SettingsGroup>
    </>
  );
}
