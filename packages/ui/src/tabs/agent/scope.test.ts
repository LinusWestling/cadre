import type { SessionSummary } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import type { groupByRepo } from '../../domains/sessions/repoGroups.ts';
import { isFolded } from './scope.ts';

let n = 0;
const mk = (repoId: string, o: Partial<SessionSummary> = {}): SessionSummary => {
  n += 1;
  return {
    id: `s${n}`,
    repoId,
    worktreePath: `/${repoId}`,
    provider: 'claude',
    backend: 'claude-native',
    title: `s${n}`,
    state: 'idle',
    mode: 'accept-edits',
    origin: 'user',
    depth: 0,
    autoDelegate: false,
    createdAt: `2026-01-01T00:00:${String(n).padStart(2, '0')}Z`,
    updatedAt: `2026-01-01T00:00:${String(n).padStart(2, '0')}Z`,
    ...o,
  } as SessionSummary;
};

describe('isFolded', () => {
  const g = (o: Partial<ReturnType<typeof groupByRepo>[number]> = {}) => ({
    repoId: 'x',
    name: 'x',
    folder: false,
    sessions: [],
    running: 0,
    needs: 0,
    total: 1,
    active: 0,
    updatedAt: '',
    ...o,
  });
  it('folds a repository with nothing active, but not the one the window is in', () => {
    expect(isFolded(g(), {})).toBe(true);
    expect(isFolded(g(), {}, { current: 'x' })).toBe(false);
    expect(isFolded(g({ running: 1 }), {})).toBe(false);
  });
  it('keeps a needs-you repository open by default (it shows in the heading when folded by hand)', () => {
    expect(isFolded(g({ needs: 1 }), {})).toBe(false);
    expect(isFolded(g({ needs: 1 }), { x: { open: false, revealedFor: null } })).toBe(true);
  });
  it('opens a repository with ready sessions unless the user folded it', () => {
    const ready = { ...g(), ready: 1 };
    expect(isFolded(ready, {})).toBe(false);
    expect(isFolded(ready, { x: { open: false, revealedFor: null } })).toBe(true);
  });
  it('can hold a default fold under the pointer without overriding the user', () => {
    expect(isFolded(g({ needs: 1 }), {}, { defaultOpen: false })).toBe(true);
    expect(isFolded(g(), { x: { open: false, revealedFor: null } }, { defaultOpen: true })).toBe(true);
  });
  it("keeps the user's choice even while the selected session sits in the group", () => {
    const s = mk('x');
    expect(isFolded(g({ sessions: [s] }), { x: { open: false, revealedFor: s.id } })).toBe(true);
    expect(isFolded(g({ sessions: [s] }), { x: { open: true, revealedFor: null } })).toBe(false);
  });
  it('shows a group revealed for the session selected from elsewhere', () => {
    const s = mk('x');
    expect(isFolded(g({ sessions: [s] }), { x: { open: true, revealedFor: s.id } })).toBe(false);
  });
});
