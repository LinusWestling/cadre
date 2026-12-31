import { type AutomationInput, WEEKDAYS } from '@aieditor/shared';
import { changeScheduleKind } from './model.ts';
import { DayPick, Pick, TimePick } from './Pickers.tsx';

type Schedule = AutomationInput['schedule'];
const UNITS = { interval: 'hours', daily: 'day', weekly: 'week', monthly: 'month' } as const;
const KINDS = Object.keys(UNITS) as Schedule['kind'][];

/** The schedule as a sentence: Every week on Monday at 08:00. */
export function When({ schedule, onChange }: { schedule: Schedule; onChange: (schedule: Schedule) => void }) {
  const { kind } = schedule;
  return (
    <>
      Every
      {kind === 'interval' && (
        <input
          className="auto-field"
          type="number"
          aria-label="Hours"
          required
          min={1}
          max={720}
          value={schedule.hours || ''}
          onChange={(e) => onChange({ ...schedule, hours: e.currentTarget.valueAsNumber || 0 })}
        />
      )}
      <Pick
        label="How often"
        value={kind}
        width={140}
        options={KINDS.map((value) => ({
          value,
          label: value === 'interval' && kind === 'interval' && schedule.hours === 1 ? 'hour' : UNITS[value],
        }))}
        onPick={(next) => onChange(changeScheduleKind(schedule, next))}
      />
      {kind === 'weekly' && (
        <>
          on
          <Pick
            label="Weekday"
            value={schedule.day}
            options={WEEKDAYS.map((label, i) => ({ value: i + 1, label }))}
            onPick={(day) => onChange({ ...schedule, day })}
          />
        </>
      )}
      {kind === 'monthly' && (
        <>
          on day
          <DayPick value={schedule.day} onPick={(day) => onChange({ ...schedule, day })} />
        </>
      )}
      {kind !== 'interval' && (
        <>
          at
          <TimePick value={schedule.time} onPick={(time) => onChange({ ...schedule, time })} />
        </>
      )}
    </>
  );
}
