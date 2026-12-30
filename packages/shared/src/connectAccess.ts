import type { BackendId, SessionSummary } from './domain/agents.ts';
import type { EventTopic } from './events.ts';
import type { MethodName } from './methods.ts';

/**
 * What a Connect caller may do.
 *
 * - `restricted` (the default, and the only scope a shipped build uses): the reviewed Connect allowlist.
 * - `parity`: the authorization a self-managed paired device already has (Tailscale, Cloudflare, LAN). The desktop
 *   drops its Connect-only rules and keeps every check that applies to all devices: desktop-only methods and topics,
 *   capability checks, explicit consent, trusted pairing and revocation.
 *
 * The desktop decides the scope per request from a local entitlement. The phone only reads it to avoid sending
 * requests the desktop would refuse.
 */
export type ConnectScope = 'restricted' | 'parity';

const connectMethods: ReadonlySet<MethodName> = new Set<MethodName>([
  'app.info',
  'repo.recent',
  'repo.get',
  'git.status',
  'git.trackedDiff',
  'session.list',
  'session.listPage',
  'session.get',
  'session.prompt',
  'session.cancel',
  'permission.list',
  'devices.unpairSelf',
  'push.native.registration',
  'push.native.register',
  'push.native.summary',
  'push.native.activity',
]);

const connectTopics: ReadonlySet<EventTopic> = new Set<EventTopic>([
  'repo.updated',
  'repo.forgotten',
  'session.created',
  'session.updated',
  'session.removed',
  'session.item',
  'toolcall.updated',
  'permission.requested',
  'permission.resolved',
]);

export const isConnectMethod = (method: MethodName, scope: ConnectScope = 'restricted') =>
  scope === 'parity' || connectMethods.has(method);
export const isConnectTopic = (topic: EventTopic, scope: ConnectScope = 'restricted') =>
  scope === 'parity' || connectTopics.has(topic);

// Never send untrusted text as keystrokes to a native terminal. New backends and modes require review.
const promptBackends: ReadonlySet<BackendId> = new Set<BackendId>([
  'codex-acp',
  'claude-acp',
  'gemini-cli-acp',
  'antigravity-acp',
  'kimi-acp',
  'minimax-acp',
]);
export function canConnectPrompt(session: SessionSummary, scope: ConnectScope = 'restricted'): boolean {
  return (
    scope === 'parity' ||
    (promptBackends.has(session.backend) &&
      ['ask', 'plan', 'accept-edits'].includes(session.mode) &&
      !session.archived &&
      !session.parentId &&
      session.origin !== 'subagent' &&
      session.pendingRelaunch?.reason !== 'mode')
  );
}
