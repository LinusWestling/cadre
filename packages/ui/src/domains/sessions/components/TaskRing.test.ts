import type { SessionTask } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TaskRing } from './TaskPin.tsx';

const task = (met: boolean[]) =>
  ({
    title: 't',
    revision: 1,
    sessionIds: [],
    completed: false,
    criteria: met.map((m, i) => ({ text: `c${i}`, met: m, evidence: m ? 'seen' : '' })),
  }) as unknown as SessionTask;
const ring = (met: boolean[]) => renderToStaticMarkup(createElement(TaskRing, { task: task(met) }));

describe('task ring', () => {
  it('fills by share and has no check before the last criterion', () => {
    expect(ring([true, false])).toContain('stroke-dasharray="0.5 1"');
    expect(ring([true, false])).not.toContain('task-check');
  });

  it('shows the check at rest when it opens finished', () => {
    expect(ring([true, true])).toContain('class="task-check"');
  });
});
