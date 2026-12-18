import { describe, expect, it } from 'vitest';
import { PLAN_STEP_MAX, type PlanEntry, planProgress } from './agents.ts';

const entry = (status: PlanEntry['status'], content = 'Do it', activeForm?: string): PlanEntry => ({
  content,
  status,
  ...(activeForm ? { activeForm } : {}),
});

describe('planProgress', () => {
  it('counts done steps and names the one in progress, in its present-tense form', () => {
    expect(
      planProgress([
        entry('completed'),
        entry('in_progress', 'Write the tests', 'Writing the tests'),
        entry('pending'),
      ]),
    ).toEqual({ done: 1, total: 3, current: 2, step: 'Writing the tests' });
  });

  it('takes the first pending step when none is in progress, and none once all are done', () => {
    expect(planProgress([entry('completed'), entry('pending', 'Ship it')])).toMatchObject({
      current: 2,
      step: 'Ship it',
    });
    expect(planProgress([entry('completed'), entry('completed')])).toEqual({ done: 2, total: 2, current: 0 });
    expect(planProgress([])).toBeUndefined();
  });

  it('keeps the step to one short line', () => {
    const step = planProgress([entry('in_progress', `  ${'word '.repeat(60)}\n`)])?.step ?? '';
    expect(step).toHaveLength(PLAN_STEP_MAX);
    expect(step.endsWith('…')).toBe(true);
    expect(step).not.toMatch(/\s{2}|\n/);
  });
});
