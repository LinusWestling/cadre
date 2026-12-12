import type { AgentBackendInfo, GitStatus, ProviderUsage } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import {
  backendLine,
  backendName,
  branchLine,
  followsTranscriptEnd,
  inWorktree,
  keyboardOccludesPhone,
  phoneGate,
  phoneStateDot,
  providerLine,
  shortPath,
} from './logic.ts';

const info = (backend: AgentBackendInfo['backend'], over: Partial<AgentBackendInfo> = {}): AgentBackendInfo =>
  ({
    backend,
    provider: backend.startsWith('claude') ? 'claude' : 'codex',
    installed: true,
    login: { status: 'signed-in', method: 'subscription' },
    modes: [],
    capabilities: {},
    ...over,
  }) as AgentBackendInfo;

describe('phone logic', () => {
  it('shows a stopped session as idle unless it waits', () => {
    expect(phoneStateDot('stopped', false)).toBe('idle');
    expect(phoneStateDot('stopped', true)).toBe('wait');
    expect(phoneStateDot('running', false)).toBe('run');
  });

  it('shortens paths on both separators', () => {
    expect(shortPath('/home/me/app/src')).toBe('app/src');
    expect(shortPath('C:\\Users\\me\\app\\src\\')).toBe('app/src');
    expect(inWorktree('/x/app.wt/wt/feat')).toBe(true);
    expect(inWorktree('C:\\x\\wt\\feat')).toBe(true);
    expect(inWorktree('/x/app')).toBe(false);
  });

  it('names the repository branch and its sync state', () => {
    const st = (branch: Partial<GitStatus['branch']>) => ({ branch }) as GitStatus;
    expect(branchLine(undefined)).toBe('');
    expect(branchLine(st({ branch: 'main', upstream: 'origin/main', ahead: 2, behind: 0 }))).toBe('main ↑2');
    expect(branchLine(st({ branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0 }))).toBe(
      'main · in sync',
    );
  });

  it('names backends and their state', () => {
    expect(backendName('claude-native')).toBe('Native');
    expect(backendName('claude-acp')).toBe('ACP');
    expect(backendName('codex-acp')).toBe('codex');
    expect(backendLine(undefined)).toBe('checking…');
    expect(backendLine(info('codex-acp', { installed: false }))).toBe('not installed');
    expect(
      backendLine(info('codex-acp', { login: { status: 'signed-out' } as AgentBackendInfo['login'] })),
    ).toBe('not signed in');
    expect(backendLine(info('codex-acp'))).toBe('signed in');
  });

  it('follows new transcript content only when the reader is near the end', () => {
    const scroll = { scrollHeight: 1400, clientHeight: 500, scrollTop: 900 };
    expect(followsTranscriptEnd(scroll)).toBe(true);
    expect(followsTranscriptEnd({ ...scroll, scrollTop: 877.5 })).toBe(true);
    expect(followsTranscriptEnd({ ...scroll, scrollTop: 875 })).toBe(false);
    expect(followsTranscriptEnd({ ...scroll, scrollHeight: 400, scrollTop: 0 })).toBe(true);
    expect(followsTranscriptEnd({ ...scroll, scrollHeight: 2000 }, 900, true)).toBe(true);
    expect(followsTranscriptEnd({ ...scroll, scrollTop: 600 }, 900, true)).toBe(false);
  });

  it('fits a keyboard-sized viewport reduction at normal scale', () => {
    expect(keyboardOccludesPhone(844, 510, 1, true, 844)).toBe(true);
    expect(keyboardOccludesPhone(844, 780, 1, true, 844)).toBe(false);
    expect(keyboardOccludesPhone(844, 510, 1.65, true, 844)).toBe(false);
  });

  it('does not pin the composer to a stale visual viewport after the input blurs', () => {
    expect(keyboardOccludesPhone(844, 694, 1, false, 844)).toBe(false);
  });

  it('recognises the keyboard when Chrome resizes both viewports', () => {
    expect(keyboardOccludesPhone(510, 510, 1, true, 844)).toBe(true);
  });

  it('describes a provider tile', () => {
    const usage = [{ provider: 'codex', windows: [{ usedPct: 41.6 }] }] as unknown as ProviderUsage[];
    expect(providerLine('claude', [info('claude-native')], [])).toBe('native');
    expect(providerLine('codex', [info('codex-acp')], usage)).toBe('42% used');
    expect(providerLine('codex', [info('codex-acp', { installed: false })], [])).toBe(
      'not found on this computer',
    );
    expect(providerLine('gemini', undefined, [])).toBe('');
  });
});

describe('phoneGate', () => {
  const base = { closeCode: undefined, hadToken: true, paired: true, seenOpen: true, slow: false };
  it('keeps the app mounted through a reconnect, so drafts survive', () => {
    expect(phoneGate({ ...base, conn: 'offline' })).toEqual({ main: true, page: null });
    expect(phoneGate({ ...base, conn: 'connecting', slow: true })).toEqual({ main: true, page: 'offline' });
  });
  it('shows no app before the first connection', () => {
    expect(phoneGate({ ...base, conn: 'connecting', seenOpen: false })).toEqual({
      main: false,
      page: 'connecting',
    });
  });
  it('tells a revoke from an unknown or rate limited token', () => {
    expect(phoneGate({ ...base, conn: 'unauthorized', closeCode: 4410 }).page).toBe('revoked');
    expect(phoneGate({ ...base, conn: 'unauthorized', closeCode: 4429 }).page).toBe('unknown');
  });
});
