import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fillArgs } from './scenario/hub.ts';
import { loadScenarios, parseScenarioTag, pickScenario, SCENARIO_DIR } from './scenarios.ts';

const STEP_TYPES = new Set([
  'text',
  'thought',
  'read',
  'search',
  'edit',
  'delete',
  'execute',
  'fetch',
  'plan',
  'subagent',
  'pause',
  'usage',
  'hub',
  'fail',
  'question',
]);

describe('scenario files', () => {
  const all = [...loadScenarios().values()];

  it('load, have the default and chat scenarios, and only known step types', () => {
    expect(all.map((s) => s.name)).toEqual(expect.arrayContaining(['default', 'chat']));
    const walk = (
      steps: { type: string; steps?: unknown[]; then?: unknown[]; denied?: unknown[] }[],
    ): void => {
      for (const s of steps) {
        expect(STEP_TYPES.has(s.type), `${s.type}`).toBe(true);
        if (s.steps) walk(s.steps as never);
        if (s.then) walk(s.then as never);
        if (s.denied) walk(s.denied as never);
      }
    };
    for (const s of all) {
      expect(s.title && s.summary && s.screens.length > 0, s.name).toBeTruthy();
      walk(s.steps);
    }
  });

  it('every scenario is listed in scenarios/README.md', () => {
    const readme = readFileSync(path.join(SCENARIO_DIR, 'README.md'), 'utf8');
    for (const s of all) expect(readme, s.name).toContain(`\`${s.name}\``);
  });
});

describe('#scenario: tags', () => {
  it('picks and strips the tag anywhere in the prompt', () => {
    expect(parseScenarioTag('fix it #scenario:crash please')).toEqual({
      name: 'crash',
      text: 'fix it please',
    });
    expect(parseScenarioTag('#scenario:Plan')).toEqual({ name: 'plan', text: '' });
    expect(parseScenarioTag('issue#scenario:x')).toEqual({ name: null, text: 'issue#scenario:x' });
  });

  it('defaults: MOCK_SCENARIO or default on turn 1, chat after', () => {
    expect(pickScenario('hi', 0, {}).scenario.name).toBe('default');
    expect(pickScenario('hi', 0, { MOCK_SCENARIO: 'plan' }).scenario.name).toBe('plan');
    expect(pickScenario('hi', 3, {}).scenario.name).toBe('chat');
  });
});
