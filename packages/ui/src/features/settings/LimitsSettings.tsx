import { HUB_LIMITS, PROVIDERS, type ProviderId } from '@aieditor/shared';
import { Toggle } from '../../design/controls.tsx';
import { useSettings } from '../../domains/settings/data.ts';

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
  if (!settings) return <div className="t3">Loading…</div>;
  return (
    <>
      <div className="card pad stack gap-2">
        <b className="sm">Concurrent sessions by provider</b>
        <p className="m0 t3 xs">
          Counts sessions across each provider’s harnesses, including sub-agents. Leave a field blank for
          unlimited sessions.
        </p>
        {(Object.keys(PROVIDERS) as ProviderId[]).map((p) => (
          <NumberLimit
            key={p}
            label={PROVIDERS[p].label}
            value={settings.providerConcurrency[p]}
            max={Number.MAX_SAFE_INTEGER}
            save={(value) => patch({ providerConcurrency: { [p]: value } })}
          />
        ))}
      </div>
      <div className="card pad stack gap-2">
        <b className="sm">Sub-agents</b>
        {(
          [
            ['maxActive', 'Active across all sessions'],
            ['maxRunningChildren', 'At once per parent'],
            ['maxRunningTotal', 'Maximum per session tree'],
            ['maxDepth', 'Maximum nesting levels'],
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
      </div>
      <div className="card pad row" data-testid="auto-resume-parents">
        <div className="stack grow">
          <b className="sm">Resume parent sessions after a limit reset</b>
          <span className="t3 xs">Continue two minutes after the reset while the app is open.</span>
        </div>
        <Toggle
          on={settings.autoResumeParents}
          onChange={(on) => void patch({ autoResumeParents: on })}
          label="Resume parent sessions after a limit reset"
        />
      </div>
      <label className="card pad row wrap">
        <span className="stack grow">
          <b className="sm">Usage warning threshold</b>
          <span className="t3 xs">When the bottom usage strip warns about a provider limit.</span>
        </span>
        <select
          className="in"
          aria-label="Usage warning threshold"
          value={settings.usageWarnPct}
          onChange={(e) => void patch({ usageWarnPct: Number(e.target.value) })}
        >
          {[...new Set([70, 80, 90, 95, 100, settings.usageWarnPct])]
            .sort((a, b) => a - b)
            .map((pct) => (
              <option key={pct} value={pct}>
                {pct === 100 ? 'At the limit' : `${pct}%`}
              </option>
            ))}
        </select>
      </label>
      <label className="card pad row wrap">
        <span className="stack grow">
          <b className="sm">Close idle agents</b>
          <span className="t3 xs">
            An agent that has waited this long has its process closed to free memory. The chat stays, and your
            next message starts it again with the same conversation.
          </span>
        </span>
        <select
          className="in"
          aria-label="Close idle agents"
          data-testid="idle-sleep"
          value={settings.idleSleepMin}
          onChange={(e) => void patch({ idleSleepMin: Number(e.target.value) })}
        >
          {[...new Set([0, 10, 30, 60, 120, settings.idleSleepMin])]
            .sort((a, b) => a - b)
            .map((min) => (
              <option key={min} value={min}>
                {min === 0 ? 'Never' : min < 60 ? `After ${min} minutes` : `After ${min / 60} h`}
              </option>
            ))}
        </select>
      </label>
      <label className="card pad row wrap">
        <span className="stack grow">
          <b className="sm">Memory limit per agent</b>
          <span className="t3 xs">
            Counts the agent and every process it started. Past this, an idle agent is restarted. A working
            agent at twice this is asked to stop what it no longer needs, and processes it left behind are
            stopped.
          </span>
        </span>
        <select
          className="in"
          aria-label="Memory limit per agent"
          data-testid="memory-limit"
          value={settings.memoryLimitMb}
          onChange={(e) => void patch({ memoryLimitMb: Number(e.target.value) })}
        >
          {[...new Set([0, 1024, 2048, 4096, 8192, settings.memoryLimitMb])]
            .sort((a, b) => a - b)
            .map((mb) => (
              <option key={mb} value={mb}>
                {mb === 0 ? 'No limit' : `${mb / 1024} GB`}
              </option>
            ))}
        </select>
      </label>
      <label className="card pad row wrap">
        <span className="stack grow">
          <b className="sm">Stop a working agent</b>
          <span className="t3 xs">
            A working agent whose processes stay above this has all of them stopped and is restarted with the
            same conversation, so it continues its task. The third time within an hour it stays stopped and
            waits for you. When the computer itself runs out of memory, the largest working agent is restarted
            whatever is chosen here.
          </span>
        </span>
        <select
          className="in"
          aria-label="Stop a working agent"
          data-testid="memory-stop"
          value={settings.memoryStopMb}
          onChange={(e) => void patch({ memoryStopMb: Number(e.target.value) })}
        >
          {[...new Set([0, 4096, 6144, 8192, 12288, 16384, settings.memoryStopMb])]
            .sort((a, b) => a - b)
            .map((mb) => (
              <option key={mb} value={mb}>
                {mb === 0 ? 'Never' : `Above ${mb / 1024} GB`}
              </option>
            ))}
        </select>
      </label>
    </>
  );
}
