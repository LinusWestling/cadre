import type { SessionSummary } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { backTarget, follow, stepBack, type Trail } from './trail.ts';

const session = (id: string, parentId?: string, origin: SessionSummary['origin'] = 'user') =>
  ({ id, origin, ...(parentId ? { parentId } : {}) }) as SessionSummary;
const a = session('a');
const b = session('b', 'a', 'subagent');
const c = session('c', 'b', 'subagent');
const hub = session('hub', 'a', 'hub');
const all = [a, b, c, hub];

describe('trail', () => {
  it('goes back through nested sub-agents, one step at a time', () => {
    let trail: Trail = follow([], b, 'a');
    trail = follow(trail, c, 'b');
    expect(trail).toEqual(['a', 'b']);
    expect(backTarget(trail, c, all)?.id).toBe('b');
    trail = stepBack(trail, 'b');
    expect(backTarget(trail, b, all)?.id).toBe('a');
    expect(stepBack(trail, 'a')).toEqual([]);
  });

  it('returns to where the sub-agent was opened from, not always to its parent', () => {
    expect(backTarget(follow([], c, 'a'), c, all)?.id).toBe('a');
  });

  it('starts afresh at anything that is no sub-agent', () => {
    expect(follow(['a', 'b'], hub, 'c')).toEqual([]);
    expect(follow(['a'], undefined, 'b')).toEqual([]);
    expect(backTarget([], a, all)).toBeUndefined();
  });

  it('leads from a sub-session to the session that started it', () => {
    expect(backTarget([], hub, all)?.id).toBe('a');
    expect(backTarget(['c'], hub, all)?.id).toBe('a');
  });

  it('adds no step for the session already shown or none shown', () => {
    expect(follow(['a'], b, 'b')).toEqual(['a']);
    expect(follow([], b, null)).toEqual([]);
  });

  it('falls back to the parent when the steps are gone, and to nothing without one', () => {
    expect(backTarget(['deleted'], b, all)?.id).toBe('a');
    expect(backTarget([], b, all)?.id).toBe('a');
    expect(backTarget([], b, [b])).toBeUndefined();
  });
});
