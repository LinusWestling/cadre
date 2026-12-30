import type { BackendId, SessionSummary } from './domain/agents.ts';
import type { EventTopic } from './events.ts';
import type { MethodName } from './methods.ts';

// The desktop enforces this policy. The phone skips unsupported requests and subscriptions to save traffic.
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

export const isConnectMethod = (method: MethodName) => connectMethods.has(method);
export const isConnectTopic = (topic: EventTopic) => connectTopics.has(topic);

// Never send untrusted text as keystrokes to a native terminal. New backends and modes require review.
const promptBackends: ReadonlySet<BackendId> = new Set<BackendId>([
  'codex-acp',
  'claude-acp',
  'gemini-cli-acp',
  'antigravity-acp',
  'kimi-acp',
  'minimax-acp',
]);
export function canConnectPrompt(session: SessionSummary): boolean {
  return (
    promptBackends.has(session.backend) &&
    ['ask', 'plan', 'accept-edits'].includes(session.mode) &&
    !session.archived &&
    !session.parentId &&
    session.origin !== 'subagent' &&
    session.pendingRelaunch?.reason !== 'mode'
  );
}
