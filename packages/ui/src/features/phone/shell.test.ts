// The phone shell's own rules: which chats the page shows, what the account icon opens, and the two headers'
// shape. The components are rendered to static markup, so nothing here needs a connection or an app provider.
import type { ProviderUsage, SessionSummary } from '@aieditor/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AccountButton } from './AccountMenu.tsx';
import { ChatHeader } from './ChatHeader.tsx';
import { ACCOUNT_MENU, SETTINGS_TABS, scopeName, sessionsInScope, usageHeadline } from './logic.ts';
import { SettingsTabs } from './SettingsPage.tsx';

const ses = (id: string, repoId: string): SessionSummary =>
  ({
    id,
    repoId,
    worktreePath: `/${repoId}`,
    provider: 'claude',
    backend: 'claude-native',
    title: id,
    state: 'idle',
    mode: 'ask',
    origin: 'user',
    depth: 0,
    autoDelegate: false,
    createdAt: '2026-12-16T10:00:00Z',
    updatedAt: '2026-12-16T10:00:00Z',
  }) as SessionSummary;

const usage = (provider: string, usedPct: number, available = true): ProviderUsage =>
  ({
    provider,
    available,
    windows: [{ id: 'w', label: '5h', usedPct }],
  }) as unknown as ProviderUsage;

describe('the chats page scope', () => {
  it('starts with every project, and narrows to one when a project is picked', () => {
    const list = [ses('a', 'r1'), ses('b', 'r2'), ses('c', 'r1')];
    expect(sessionsInScope(list, undefined)).toEqual(list);
    expect(sessionsInScope(list, undefined)).not.toBe(list);
    expect(sessionsInScope(list, 'r2').map((s) => s.id)).toEqual(['b']);
    expect(sessionsInScope(list, 'gone')).toEqual([]);
  });

  it('says All until a project is picked', () => {
    expect(scopeName(undefined)).toBe('All');
    expect(scopeName('app')).toBe('app');
  });
});

describe('the account menu', () => {
  it('is the only menu: usage, appearance and settings, in that order', () => {
    expect(ACCOUNT_MENU.map((e) => e.id)).toEqual(['usage', 'appearance', 'settings']);
    expect(ACCOUNT_MENU.map((e) => e.title)).toEqual(['Usage', 'Appearance', 'Settings']);
  });

  it('shows the fullest window of every plan, as a whole percentage', () => {
    const head = usageHeadline([usage('codex', 34), usage('claude', 17.4), usage('gemini', 99, false)], 90);
    expect(head.pct).toBe(34);
    expect(head.label).toBe('5h');
    expect(head.tone).toBe('ok');
    expect(usageHeadline([], 90).pct).toBeNull();
    expect(usageHeadline([usage('codex', 96)], 90).tone).toBe('bad');
  });
});

describe('the chats header', () => {
  const html = renderToStaticMarkup(
    createElement(ChatHeader, { scope: 'All', onScope: () => {}, onPlan: () => {}, onAccount: () => {} }),
  );

  it('has no heading of its own and no second menu', () => {
    expect(html).not.toContain('<h1');
    expect(html).not.toContain('aria-label="More"');
    expect(html.match(/<button/g) ?? []).toHaveLength(3);
  });

  it('puts the selector on the left, then Plan, then the account', () => {
    const scope = html.indexOf('data-testid="ph-repo"');
    const plan = html.indexOf('data-testid="ph-plan"');
    const account = html.indexOf('data-testid="ph-me"');
    expect(scope).toBeGreaterThan(-1);
    expect(plan).toBeGreaterThan(scope);
    expect(account).toBeGreaterThan(plan);
    expect(html).toContain('Show chats from: All');
    expect(html).toContain('aria-label="Plan"');
  });
});

describe('the account trigger', () => {
  it('is the same icon on both headers', () => {
    const html = renderToStaticMarkup(createElement(AccountButton, { onClick: () => {} }));
    expect(html).toContain('aria-label="Account"');
    expect(html).toContain('data-testid="ph-me"');
  });
});

describe('the settings switch', () => {
  it('switches between Account and Appearance', () => {
    expect(SETTINGS_TABS.map((t) => t.id)).toEqual(['account', 'appearance']);
    const html = renderToStaticMarkup(
      createElement(SettingsTabs, { value: 'appearance', onChange: () => {} }),
    );
    expect(html).toContain('data-testid="ph-settings-account"');
    expect(html).toContain('data-testid="ph-settings-appearance"');
    const tag = (id: string) => html.match(new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`))?.[0] ?? '';
    expect(tag('ph-settings-account')).toContain('aria-pressed="false"');
    expect(tag('ph-settings-appearance')).toContain('aria-pressed="true"');
  });
});
