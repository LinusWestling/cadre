import type { ProviderUsage } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ChatUsageMeters } from './ChatUsageMeters.tsx';

const now = Date.UTC(2026, 11, 28, 10);
const usage = (session: number, weekly: number): ProviderUsage => ({
  provider: 'claude',
  backend: 'claude-native',
  source: 'cli-command',
  login: { status: 'signed-in', method: 'native' },
  available: true,
  updatedAt: new Date(now).toISOString(),
  windows: [
    { id: 'session', label: '5-hour', usedPct: session, resetsAt: new Date(now + 3_600_000).toISOString() },
    { id: 'weekly', label: '7-day', usedPct: weekly, resetsAt: new Date(now + 90_000_000).toISOString() },
  ],
});
const render = (reading: ProviderUsage | undefined, level: number | null = 90) =>
  renderToStaticMarkup(
    createElement(ChatUsageMeters, {
      provider: 'claude',
      usage: reading,
      context: { usedTokens: 172_000, limitTokens: 1_000_000 },
      sessionSpend: undefined,
      level,
      now,
      button: { current: null },
      toggle: vi.fn(),
      open: false,
      wide: true,
      panelId: 'usage',
    }),
  );

it('shows the context and only the plan window closest to its end', () => {
  const html = render(usage(53, 15));
  expect(html).toContain('Context 17% used. Claude Code 5-hour limit 53% used');
  expect(html).toContain('meter-session');
  expect(html).not.toContain('meter-weekly');
  expect(html).not.toContain('<small>');
  expect(html).not.toContain('role="tooltip"');
});

it('adds the reset time from the warning level, and not when the warning is off', () => {
  expect(render(usage(53, 92))).toMatch(/meter-weekly.*<small>resets /);
  expect(render(usage(53, 92), null)).not.toContain('<small>');
});

it('keeps the reset time at 100 %, unless the status beside it already names it', () => {
  expect(render(usage(53, 100), null)).toMatch(/meter-weekly.*<small>resets /);
  const resetsAt = new Date(now + 3_600_000).toISOString();
  const paused = render({ ...usage(53, 100), limitHit: { windowId: 'weekly', resetsAt } });
  expect(paused).toContain('data-tone="bad"');
  expect(paused).not.toContain('<small>');
});

it('works without a plan reading', () => {
  expect(render(undefined)).toContain('aria-label="Usage. Context 17% used"');
});
