import { type AutomationInput, WEEKDAYS } from '@aieditor/shared';
import { changeScheduleKind } from './model.ts';
import { Pick } from './parts.tsx';

type Schedule = AutomationInput['schedule'];
const UNITS = { interval: 'hours', daily: 'day', weekly: 'week', monthly: 'month' } as const;

/** Every month has these. */
const MONTH_DAYS = Array.from({ length: 28 }, (_, i) => i + 1);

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
        aria-label="How often"
        value={kind}
        onChange={(e) => onChange(changeScheduleKind(schedule, e.currentTarget.value as Schedule['kind']))}
      >
        {Object.entries(UNITS).map(([value, label]) => (
          <option key={value} value={value}>
            {value === 'interval' && kind === 'interval' && schedule.hours === 1 ? 'hour' : label}
          </option>
        ))}
      </Pick>
      {kind === 'weekly' && (
        <>
          on
          <Pick
            aria-label="Weekday"
            value={schedule.day}
            onChange={(e) => onChange({ ...schedule, day: Number(e.currentTarget.value) })}
          >
            {WEEKDAYS.map((day, i) => (
              <option key={day} value={i + 1}>
                {day}
              </option>
            ))}
          </Pick>
        </>
      )}
      {kind === 'monthly' && (
        <>
          on day
          <Pick
            aria-label="Day of month"
            value={schedule.day}
            onChange={(e) => onChange({ ...schedule, day: Number(e.currentTarget.value) })}
          >
            {MONTH_DAYS.map((day) => (
              <option key={day}>{day}</option>
            ))}
          </Pick>
        </>
      )}
      {kind !== 'interval' && (
        <>
          at
          <input
            className="auto-field"
            type="time"
            aria-label="Time"
            required
            value={schedule.time}
            onChange={(e) => onChange({ ...schedule, time: e.currentTarget.value })}
          />
        </>
      )}
    </>
  );
}
