import type { BackendId, SessionSummary } from './domain/agents.ts';
import type { EventTopic } from './events.ts';
import type { MethodName } from './methods.ts';

/**
 * What a Connect phone may do.
 *
 * - `full` (the default for a paired phone): what the same phone may do on a self-managed connection (Tailscale,
 *   Cloudflare). Every check that applies to all devices stays: desktop-only methods and topics, capability checks,
 *   explicit consent, trusted pairing and revocation.
 * - `limited`: read, reply and stop, and this phone's own notifications. The lists below.
 *
 * The desktop stores the choice with the device and reads it again for every request. Either side can change it
 * unless the desktop locked it. The phone only reads it to avoid requests the desktop would refuse. A caller
 * without a stored choice is `limited`.
 */
export type ConnectScope = 'full' | 'limited';

/** `locked`: only the computer can change the access. */
export interface ConnectAccess {
  access: ConnectScope;
  locked: boolean;
}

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
  'devices.access.get',
  'devices.access.set',
  'devices.identify',
  // These three concern only the phone that asks.
  'devices.notificationPreferences.get',
  'devices.notificationPreferences.set',
  'push.status',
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
  'push.permissionChanged',
]);

export const isConnectMethod = (method: MethodName, scope: ConnectScope = 'limited') =>
  scope === 'full' || connectMethods.has(method);
export const isConnectTopic = (topic: EventTopic, scope: ConnectScope = 'limited') =>
  scope === 'full' || connectTopics.has(topic);

// Never send untrusted text as keystrokes to a native terminal. New backends and modes require review.
const promptBackends: ReadonlySet<BackendId> = new Set<BackendId>([
  'codex-acp',
  'claude-acp',
  'gemini-cli-acp',
  'antigravity-acp',
  'kimi-acp',
  'minimax-acp',
]);
export function canConnectPrompt(session: SessionSummary, scope: ConnectScope = 'limited'): boolean {
  return (
    scope === 'full' ||
    (promptBackends.has(session.backend) &&
      ['ask', 'plan', 'accept-edits'].includes(session.mode) &&
      !session.archived &&
      !session.parentId &&
      session.origin !== 'subagent' &&
      session.pendingRelaunch?.reason !== 'mode')
  );
}
