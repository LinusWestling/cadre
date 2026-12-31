/**
 * Daemon → client events. Clients subscribe by topic (`events.subscribe`).
 * Topics in DESKTOP_ONLY_TOPICS are never sent to paired devices.
 */

import type { PromptProposal } from './assistantPrompts.ts';
import type { ChatItem, RepoTaskSnapshot, SessionSummary, ToolCall } from './domain/agents.ts';
import type {
  HubMessage,
  PermissionRequest,
  PermissionResolution,
  SessionLimitOverride,
  SpawnRequest,
  SpawnResolution,
} from './domain/approvals.ts';
import type { AutomationState } from './domain/automations.ts';
import type { Connector } from './domain/connectors.ts';
import type { GitStatus, RepoInfo } from './domain/git.ts';
import type { IssueSync, NoteSummary, PlanAccess, PlanChange, PlanTodo } from './domain/plan.ts';
import type { InstalledPlugin } from './domain/plugins.ts';
import type {
  DevServerLog,
  DevServerState,
  NativeAttention,
  PairedDevice,
  PendingPairing,
  PreviewItem,
  RemoteStatus,
  Settings,
  TerminalInfo,
} from './domain/system.ts';
import type { ProviderUsage } from './domain/usage.ts';
import type { ConnectorProposal } from './hubTools.ts';
export interface EventMap {
  'plan.deleteRequested': {
    section: 'todos' | 'notes' | 'board';
    id: string;
    revision: number;
    repoId: string;
    title: string;
    session: string;
    policy: number;
  };
  'plan.notes': PlanChange<NoteSummary>;
  'plan.todos': PlanChange<PlanTodo>;
  'plan.sync': IssueSync[];
  'plan.access': PlanAccess;
  'repo.updated': RepoInfo;
  /** Taken off the project lists. */
  'repo.forgotten': { repoId: string };
  'git.changed': GitStatus;
  'fs.changed': { repoId: string; paths: string[] };

  'session.created': SessionSummary;
  'session.updated': SessionSummary;
  'session.tasksChanged': RepoTaskSnapshot;
  'session.removed': { sessionId: string };
  /** `append` a new item or `replace` one with the same id (streaming text, tool status). */
  'session.item': { sessionId: string; op: 'append' | 'replace'; item: ChatItem };
  'toolcall.updated': ToolCall;

  'permission.requested': PermissionRequest;
  'permission.resolved': PermissionResolution;

  'hub.spawnRequested': SpawnRequest;
  'hub.spawnResolved': SpawnResolution;
  'hub.message': HubMessage;
  'hub.limitOverride.updated': SessionLimitOverride;
  'hub.limitOverride.removed': Pick<SessionLimitOverride, 'sessionId' | 'limit'>;

  'usage.updated': ProviderUsage;

  'preview.output': PreviewItem;
  'preview.changed': { repoIds: string[] };
  /** Desktop only: everything an open HTML page (`preview.page`) asked for and did not get so far. */
  'preview.missing': { pageId: string; files: string[] };
  'devserver.state': DevServerState;
  'devserver.activity': {
    provider: SessionSummary['provider'];
    repoId: string;
    sessionId: string;
    requestId: string;
    phase: 'finding' | 'acting' | 'finished' | 'failed';
    configs: string[];
  };
  'devserver.log': DevServerLog & { repoId: string; configId: string };

  'terminal.opened': TerminalInfo;
  'terminal.data': { terminalId: string; data: string };
  'terminal.exit': { terminalId: string; exitCode: number | null };
  /** Claude native mode (W3): a terminal dialog to answer and/or a queued message. */
  'native.attention': NativeAttention;

  'remote.status': RemoteStatus;
  /** Desktop only: a phone entered a valid code; compare words and confirm (ob-pair). */
  'pairing.pending': PendingPairing;
  /** Desktop only: `connect.status` changed. */
  'connect.changed': { phones: number };
  'pairing.resolved': { pairingId: string; outcome: 'paired' | 'rejected' | 'expired' | 'cancelled' };
  /** Desktop only: device list changed (paired, revoked, connected, push on/off). */
  'devices.changed': PairedDevice[];
  /** A desktop push permission changed. Each device re-reads only its own status. */
  'push.permissionChanged': null;
  'settings.changed': Settings;
  'settings.prompt.changed': PromptProposal[];
  /** The connector list changed (names only, never the stored values). */
  'connectors.changed': Connector[];
  'plugins.changed': InstalledPlugin[];
  'automations.changed': AutomationState;
  'automations.notice': { name: string; failed: boolean; sessionId?: string };
  /** Desktop-only drafts awaiting review in their originating chats. */
  'connectors.proposals': ConnectorProposal[];
}

export type EventTopic = keyof EventMap;

export const DESKTOP_ONLY_TOPICS: ReadonlySet<EventTopic> = new Set<EventTopic>([
  'plan.sync',
  'plan.access',
  'plan.deleteRequested',
  'preview.missing',
  'devserver.activity',
  'terminal.opened',
  'terminal.data',
  'terminal.exit',
  'pairing.pending',
  'connect.changed',
  'pairing.resolved',
  'devices.changed',
  'settings.prompt.changed',
  'connectors.proposals',
  'plugins.changed',
  'automations.changed',
  'automations.notice',
]);
