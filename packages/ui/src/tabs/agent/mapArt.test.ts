import type { ChatItem, ToolKind, ToolStatus } from '@aieditor/shared';
import { describe, expect, it, vi } from 'vitest';
import { type Activity, activity, excerpt, moving } from './mapActivity.ts';
import { copyOrb, watchMapTheme } from './mapMotion.ts';
import { blend, positions } from './mapParticles.ts';

const tool = (kind: ToolKind, status: ToolStatus = 'running'): ChatItem => ({
  id: kind,
  kind: 'tool',
  at: 'now',
  toolCall: { id: kind, sessionId: 'a', title: 'arbitrary', kind, status, startedAt: 'now' },
});

describe('Agent map particle activity', () => {
  it.each([
    ['read', 'Reading'],
    ['search', 'Reading'],
    ['edit', 'Editing'],
    ['execute', 'Running'],
    ['other', 'Working'],
  ] as const)('uses the confirmed running %s tool', (kind, visual) => {
    expect(activity('Working', [tool(kind)]).visual).toBe(visual);
    expect(moving(visual)).toBe(true);
  });
  it.each(['queued', 'not-sent', 'unconfirmed'] as const)(
    'keeps the active tool until the %s prompt is delivered',
    (delivery) => {
      const prompt = {
        kind: 'user',
        source: 'desktop',
        id: 'next',
        text: 'next step',
        at: 'then',
        delivery,
      } as const;
      const current = tool('execute');
      expect(activity('Working', excerpt([current, prompt])).visual).toBe('Running');
      expect(
        activity('Working', excerpt([current, { ...prompt, delivery: 'sent', sentAt: 'then' }])).visual,
      ).toBe('Working');
    },
  );
  it('keeps parallel work but discards a finished tool and a stale previous turn', () => {
    expect(activity('Working', [tool('edit'), tool('read', 'completed')])).toMatchObject({
      visual: 'Editing',
      tool: { id: 'edit' },
    });
    expect(
      activity('Working', [
        tool('edit'),
        { kind: 'user', source: 'desktop', text: 'again', id: '2', at: 'now' },
      ]).visual,
    ).toBe('Working');
    expect(activity('Working', [tool('edit', 'pending')]).visual).toBe('Working');
    expect(
      activity('Working', [tool('edit')], [{ id: 'edit', status: 'completed', at: 'now', title: 'edit' }])
        .visual,
    ).toBe('Working');
  });
  it.each(['Idle', 'Paused', 'Needs you', 'Sign in', 'Stopped', 'Stopping', 'Failed', 'Done'] as const)(
    'keeps %s still despite stale work',
    (s) => {
      expect(activity(s, [tool('execute')]).visual).toBe(s);
      expect(moving(s)).toBe(false);
    },
  );
});

describe.each([true, false])('Agent particles (lead %s)', (big) => {
  const phases: Activity[] = [
    'Idle',
    'Paused',
    'Needs you',
    'Sign in',
    'Stopped',
    'Stopping',
    'Failed',
    'Done',
  ];
  it('gives each resting state a distinct nonempty shape', () => {
    const shapes = phases.map((s) => positions(big, s, 0).filter((p) => p[3] > 0));
    expect(shapes.every((shape) => shape.length > 40)).toBe(true);
    expect(new Set(shapes.map((shape) => JSON.stringify(shape))).size).toBe(phases.length);
  });
  it('moves the working particles and resumes from an interrupted stop without jumping', () => {
    const running = positions(big, 'Working', 1);
    const next = positions(big, 'Working', 2);
    expect(running).not.toEqual(next);
    const stopped = positions(big, 'Stopped', 1);
    const interrupted = blend(running, stopped, 0.45, big, 'Stopped');
    expect(interrupted).not.toEqual(stopped);
    expect(blend(interrupted, next, 0, big, 'Working')).toEqual(interrupted);
    expect(blend(interrupted, next, 1, big, 'Working')).toEqual(next);
    expect(interrupted.every((p) => p.every(Number.isFinite))).toBe(true);
  });
});
it.each(['Reading', 'Editing', 'Running'] as const)('animates %s separately from normal work', (s) => {
  const points = positions(false, s, 0);
  expect(points).not.toEqual(positions(false, s, 1));
  expect(points).not.toEqual(positions(false, 'Working', 0));
});

describe('Agent map canvas refresh', () => {
  it('replaces the whole flight bitmap on reversal, including the old transparent regions', () => {
    const orb = {} as HTMLCanvasElement;
    const ctx = { clearRect: vi.fn(), drawImage: vi.fn() };
    const flight = { width: 440, height: 440, getContext: () => ctx } as unknown as HTMLCanvasElement;
    copyOrb(orb, flight);
    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 440, 440);
    expect(ctx.drawImage).toHaveBeenCalledWith(orb, 0, 0);
    expect(ctx.clearRect).toHaveBeenCalledBefore(ctx.drawImage);
  });
  it('repaints unchanged activity on accent toggles and disconnects on cleanup', () => {
    const refresh = vi.fn();
    const disconnect = vi.fn();
    const root = {} as HTMLElement;
    let toggleAccent: () => void = () => {};
    vi.stubGlobal(
      'MutationObserver',
      class {
        disconnect = disconnect;
        constructor(callback: () => void) {
          this.observe = (node, options) => {
            if (node === root && options.attributes && options.attributeFilter?.includes('data-accent'))
              toggleAccent = callback;
          };
        }
        observe: (node: Node, options: MutationObserverInit) => void;
      },
    );
    try {
      const observer = watchMapTheme(root, refresh);
      toggleAccent();
      expect(refresh).toHaveBeenCalledOnce();
      observer.disconnect();
      expect(disconnect).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
