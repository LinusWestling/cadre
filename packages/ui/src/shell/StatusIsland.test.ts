import type { PermissionRequest, SessionSummary } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import type { IslandAsk } from './island.ts';
import { confirmedReceipt, stackDepth } from './StatusIsland.tsx';

const session = {
  id: 's1',
  title: 'Build terrain explorer',
  state: 'running',
  archived: false,
  origin: 'user',
  provider: 'claude',
  createdAt: '2026-12-15T10:00:00.000Z',
  updatedAt: '2026-12-15T10:00:00.000Z',
} as unknown as SessionSummary;

const shell = {
  id: 'p1',
  sessionId: 's1',
  kind: 'shell',
  title: 'npm run build',
  detail: { command: 'npm run build' },
  options: [
    { id: 'yes', kind: 'allow_once', label: 'Allow once' },
    { id: 'always', kind: 'allow_always', label: 'Allow always' },
    { id: 'no', kind: 'reject_once', label: 'Deny' },
  ],
  source: 'acp',
  createdAt: '2026-12-15T10:00:00.000Z',
} as unknown as PermissionRequest;

const plan = {
  ...shell,
  id: 'p2',
  detail: { tool: 'switch_mode' },
  options: [
    { id: 'go', kind: 'allow_once', label: 'Yes, and auto-accept edits' },
    { id: 'stop', kind: 'reject_once', label: 'No, keep planning' },
  ],
} as unknown as PermissionRequest;

const ask = (perm: PermissionRequest | undefined, id = perm?.id ?? 'wait:s1'): IslandAsk => ({
  id,
  session,
  createdAt: '2026-12-15T10:00:00.000Z',
  ...(perm ? { perm } : {}),
});

describe('confirmedReceipt', () => {
  it('says what the daemon confirmed for the request on show', () => {
    const shown = ask(shell);
    expect(confirmedReceipt(shown, shown.perm?.id, 'yes')).toEqual({
      id: 'p1',
      text: 'Allowed · Build terrain explorer',
    });
    expect(confirmedReceipt(shown, shown.perm?.id, 'no')?.text).toBe('Denied · Build terrain explorer');
    expect(confirmedReceipt(shown, shown.perm?.id, 'no', true)?.text).toBe(
      'Denied with a note · Build terrain explorer',
    );
  });

  it('recognises a second denial even when it is grouped with other choices', () => {
    const shown = ask({
      ...shell,
      options: [...shell.options, { id: 'never', kind: 'reject_always', label: 'Never allow' }],
    });
    expect(confirmedReceipt(shown, shell.id, 'never')?.text).toBe('Denied · Build terrain explorer');
  });

  it('keeps a plan approval in its own words', () => {
    const shown = ask(plan);
    expect(confirmedReceipt(shown, plan.id, 'stop')?.text).toBe('No, keep planning · Build terrain explorer');
    expect(confirmedReceipt(shown, shown.perm?.id, 'go')?.text).toBe(
      'Yes, and auto-accept edits · Build terrain explorer',
    );
  });

  it('gives no receipt for a confirmation that is not for the request on show', () => {
    const answered = ask(shell);
    expect(confirmedReceipt(answered, plan.id, 'yes')).toBeNull();
    expect(confirmedReceipt(answered, undefined, 'yes')).toBeNull();
  });

  it('gives no receipt for an option the request does not offer, or a request without buttons', () => {
    const shown = ask(shell);
    expect(confirmedReceipt(shown, shown.perm?.id, 'maybe')).toBeNull();
    expect(confirmedReceipt(ask(undefined), undefined, 'yes')).toBeNull();
  });
});

describe('stackDepth', () => {
  it('shows the queue behind the front request, at most two cards', () => {
    expect(stackDepth(1)).toBe(0);
    expect(stackDepth(2)).toBe(1);
    expect(stackDepth(3)).toBe(2);
    expect(stackDepth(9)).toBe(2);
    expect(stackDepth(0)).toBe(0);
  });
});
