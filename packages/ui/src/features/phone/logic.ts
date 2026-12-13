import type {
  AgentBackendInfo,
  BackendId,
  GitStatus,
  ProviderId,
  ProviderUsage,
  SessionState,
} from '@aieditor/shared';
import { stateDot } from '../../domains/sessions/logic.ts';

/** Pure phone-only presentation rules. Shared ones live in domains/<domain>/logic.ts. */

/** The domain's stateDot; the phone shows a stopped session as idle (the desktop shows it as done). */
export const phoneStateDot = (s: SessionState, waiting: boolean): string =>
  s === 'stopped' && !waiting ? 'idle' : stateDot(s, waiting);

/** The last two segments of a path ("app/src"), split on both separators (Windows, D19). */
export const shortPath = (p: string): string => p.split(/[\\/]/).filter(Boolean).slice(-2).join('/');

export function branchLine(st?: GitStatus): string {
  if (!st) return '';
  const b = st.branch;
  const name = b.branch ?? `detached ${b.oid?.slice(0, 7) ?? ''}`;
  const sync = b.upstream
    ? b.ahead || b.behind
      ? `${b.ahead ? ` ↑${b.ahead}` : ''}${b.behind ? ` ↓${b.behind}` : ''}`
      : ' · in sync'
    : '';
  return `${name}${sync}`;
}

/** A worktree checkout (the header says "· worktree"), on either separator. */
export const inWorktree = (p: string): boolean => /[\\/]wt[\\/]|\.worktrees/.test(p);

/** The harness name on the new-session picker: Native, ACP, or the backend id without "-acp". */
export const backendName = (b: BackendId): string =>
  b === 'claude-native' ? 'Native' : b === 'claude-acp' ? 'ACP' : b.replace(/-acp$/, '');

/** The status line under a harness choice: install / sign-in state, else its plan. */
export function backendLine(a: AgentBackendInfo | undefined): string {
  if (!a) return 'checking…';
  if (!a.installed) return 'not installed';
  if (a.login.status === 'signed-out' || a.login.status === 'expired') return 'not signed in';
  return a.mock ? 'mock' : (a.login.plan ?? (a.login.method === 'api-key' ? 'API key' : 'signed in'));
}

/** The line under a provider tile: native, its usage, mock, missing, or how it is signed in. */
export function providerLine(
  p: ProviderId,
  agents: AgentBackendInfo[] | undefined,
  usage: ProviderUsage[],
): string {
  const a = agents?.find((x) => x.provider === p && x.installed) ?? agents?.find((x) => x.provider === p);
  const w = usage.find((x) => x.provider === p)?.windows[0];
  if (a?.backend === 'claude-native') return 'native';
  if (w?.usedPct != null) return `${Math.round(w.usedPct)}% used`;
  if (a?.mock) return 'mock';
  if (a && !a.installed) return 'not found on this computer';
  return a?.login.method === 'api-key' ? 'API key' : (a?.login.plan ?? (a ? 'signed in' : ''));
}

/** Preserve follow mode when layout grows and an earlier scroll event arrives at the same offset. */
export function followsTranscriptEnd(
  {
    scrollHeight,
    clientHeight,
    scrollTop,
  }: { scrollHeight: number; clientHeight: number; scrollTop: number },
  previousTop = scrollTop + 1,
  following = false,
): boolean {
  const nearEnd = scrollHeight - clientHeight - scrollTop <= 24;
  return nearEnd || (following && scrollTop >= previousTop);
}

/** Compare to the unfocused height too: Android can resize both viewports for the keyboard. */
export function keyboardOccludesPhone(
  layoutHeight: number,
  visibleHeight: number,
  scale: number,
  editing: boolean,
  restingHeight: number,
): boolean {
  return editing && Math.abs(scale - 1) < 0.01 && Math.max(layoutHeight, restingHeight) - visibleHeight > 120;
}

/** What the paired phone shows for the connection: the app (`main`), a page over or instead of it, or both. */
export function phoneGate(c: {
  conn: 'connecting' | 'open' | 'unauthorized' | 'offline';
  closeCode: number | undefined;
  hadToken: boolean;
  paired: boolean;
  /** Connected at least once since launch. */
  seenOpen: boolean;
  /** Not connected for longer than a quick reconnect takes. */
  slow: boolean;
}): { main: boolean; page: 'revoked' | 'unknown' | 'offline' | 'connecting' | null } {
  if (c.conn === 'unauthorized') {
    if (c.hadToken && c.closeCode === 4410) return { main: false, page: 'revoked' };
    // Includes 4429: only a token the daemon does not know is ever rate limited.
    if (c.hadToken || !c.paired) return { main: false, page: 'unknown' };
  }
  if (c.conn === 'open') return { main: true, page: null };
  if (c.slow) return { main: c.seenOpen, page: 'offline' };
  return c.seenOpen ? { main: true, page: null } : { main: false, page: 'connecting' };
}
