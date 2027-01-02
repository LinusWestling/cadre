import { APP_SLUG } from '../app.ts';
import type { AssistantPrompt, PromptKey } from '../assistantPrompts.ts';
import type { ConnectAccess } from '../connectAccess.ts';
import type { ApprovalMode, BackendId, ProviderId } from './agents.ts';

/* ---------------- preview + dev server (D11, D16) ---------------- */

export type PreviewKind =
  | 'pdf'
  | 'image'
  | 'markdown'
  | 'csv'
  | 'office'
  | 'video'
  | 'audio'
  | 'svg'
  | 'html'
  | 'text'
  | 'unknown';

export interface PreviewItem {
  id: string;
  repoId: string;
  path: string;
  kind: PreviewKind;
  size: number;
  /** Feed timestamp for agent outputs, filesystem modification time otherwise. */
  mtimeMs: number;
  /** Current filesystem modification time when the feed uses the agent's completion time. */
  fileMtimeMs?: number;
  /** Set when an agent produced it (pv-outputs: agent outputs auto-surface). */
  sessionId?: string;
  origin: 'agent-output' | 'file';
}

/** One entry of `.{{APP_NAME}}/run.json`. */
export interface DevServerConfig {
  id: string;
  name: string;
  command: string;
  cwd?: string;
  port: number;
  env?: Record<string, string>;
}

/** UTF-16 position after this chunk in one process's output, even after the retained tail rolls. */
export interface DevServerLog {
  runId: string;
  end: number;
  chunk: string;
}

export interface DevServerState {
  repoId: string;
  configId: string;
  status: 'stopped' | 'starting' | 'running' | 'crashed';
  pid?: number;
  /** Local URL, desktop only. */
  localUrl?: string;
  /** Proxied URL on the isolated loopback preview origin. */
  previewUrl?: string;
  exitCode?: number;
  /**
   * A server running outside the selected configuration list, including one managed by a nearby workspace
   * (its `configId` is `detected:<port>`). It can be previewed and stopped, not started.
   */
  detected?: {
    /** One external listener instance. A replacement can reuse both port and PID. */
    instanceId?: string;
    port: number;
    pid: number;
    command: string;
    cwd: string;
    managed?: { repoId: string; configId: string };
  };
}

/** `configId` of a detected server. */
export const DETECTED_PREFIX = 'detected:';

/* ---------------- terminal drawer (D15, desktop only) ---------------- */

export interface TerminalInfo {
  id: string;
  repoId: string;
  cwd: string;
  title: string;
  cols: number;
  rows: number;
  alive: boolean;
  /** A drawer command keeps its output after it exits. */
  command?: { exitCode?: number | null };
  /** Set when this PTY runs a Claude native session (W3) instead of a drawer shell. */
  sessionId?: string;
}

/** A dialog Claude shows in its own terminal with no hook behind it (trust, promos, pickers). W3. */
export interface NativeDialog {
  /** A single-use reply to the visible Claude dialog. No terminal access or scrollback. */
  reply?: { id: string; context: string };
  /** The question above the options, when one could be read. */
  title: string | null;
  /** Options top to bottom; `n` is 1-based. Empty when the options could not be read. */
  options: { n: number; label: string; selected: boolean }[];
}

/** Only replace a known pair. Claude has shipped both orders and either cursor position. */
export function folderTrustChoices(dialog: NativeDialog | null | undefined) {
  if (dialog?.options.length !== 2) return null;
  const title = dialog.title?.trim().replace(/\s+/g, ' ');
  if (
    !title ||
    !/^(?:Quick safety check: )?(?:Do you trust (?:the files in )?this folder|Is this a project you created or one you trust)\?(?: \(Like .*)?$/i.test(
      title,
    )
  )
    return null;
  const trust = dialog.options.find((o) => /^yes,?\s+(?:i trust this folder|proceed)$/i.test(o.label.trim()));
  const exit = dialog.options.find((o) => /^no,?\s+exit$/i.test(o.label.trim()));
  if (!trust || !exit || trust.n === exit.n || trust.selected === exit.selected) return null;
  return { trust: trust.n, exit: exit.n };
}

/** Claude's flagged-prompt dialog offers an explicit model switch or a return to the editor. */
export function flaggedPromptChoices(dialog: NativeDialog | null | undefined) {
  if (dialog?.options.length !== 2) return null;
  // Inspect one terminal row at a time. Whitespace and borders belong to the row, not the label.
  const rows = [dialog.title, dialog.reply?.context].join('\n').split('\n');
  let category: string | undefined;
  for (const row of rows) {
    const label = row
      .trim()
      .replace(/^[│|]|[│|]$/g, '')
      .trim();
    category = /^Details:\s*`?\[([^\]]+)\]`?$/i.exec(label)?.[1]?.trim();
    if (category) break;
  }
  if (!category) return null;
  const edit = dialog.options.find((o) => /^Edit prompt and retry with \S/i.test(o.label));
  const switchModel = dialog.options.find((o) => /^Switch to \S/i.test(o.label));
  if (!edit || !switchModel || edit.n === switchModel.n || edit.selected === switchModel.selected)
    return null;
  return { edit: edit.n, switchModel: switchModel.n, category };
}

/** What a Claude native session needs from the user right now (W3, event + method `native.attention`). */
export interface NativeAttention {
  sessionId: string;
  terminalId: string | null;
  dialog: NativeDialog | null;
  /** A message waiting for Claude's input box (sent by itself once it is free). */
  queued: string | null;
  /** The desktop can resolve a draft blocking the next paste. Never send the draft itself. */
  blockedDraft?: boolean;
  /** One explicit discard of the draft Claude returned to its input box. */
  returnedDraft?: { id: string };
  /** The chat view is built from Claude's transcript; 'broken' = it cannot be followed, show the TUI. */
  transcript: 'ok' | 'broken';
}

/* ---------------- remote + pairing + push (D2, D7, D17, D27) ---------------- */

export type RemoteProviderId = 'tailscale' | 'cloudflare';

/** The owner-hosted relay (D118). Any Cadre install can use it: phones prove themselves with App Attest (D120). */
export const DEFAULT_PUSH_RELAY_URL = `https://relay.${APP_SLUG}.norrbits.com`;

export interface RemoteStatus {
  provider: RemoteProviderId | null;
  state: 'off' | 'starting' | 'on' | 'error';
  /** Public app origin, e.g. https://studio-mac.tailnet.ts.net */
  appUrl?: string;
  error?: string;
  connectedDevices: number;
  /** Provider caveat to keep visible, e.g. the Certificate Transparency note for Tailscale. */
  warning?: string;
  /** Current setup step while `starting` (ob-remote-cf checklist), e.g. 'tunnel' | 'access-test'. */
  step?: RemoteSetupStep;
  /** Cloudflare: the email the Access policy must allow (display only, set by the owner). */
  accessEmail?: string;
  /** A URL the user must open to finish setup (Tailscale consent page, cloudflared login). */
  actionUrl?: string;
}

export type RemoteSetupStep = 'detect' | 'login' | 'tunnel' | 'dns' | 'access-test' | 'serve';

/** What `remote.providers` found on this computer (ob-remote, st-remote). Never installs anything. */
export interface RemoteProviderInfo {
  id: RemoteProviderId;
  installed: boolean;
  /** Absolute path of the CLI that was found. */
  command?: string;
  version?: string;
  /** Tailscale: logged in and connected. Cloudflare: `cloudflared tunnel login` was done. */
  ready: boolean;
  /** Tailscale: MagicDNS name of this machine, e.g. studio-mac.tail1234.ts.net. */
  hostname?: string;
  /** Tailscale: HTTPS certificates enabled for the tailnet (needed for remote access). */
  httpsReady?: boolean;
  /** Plain-language problem, e.g. "Tailscale is stopped". */
  problem?: string;
}

/** The managed relay as the desktop shows it. Desktop only, and never with a credential, route or key. */
export interface ConnectStatus {
  /**
   * `gone`: the relay no longer knows this account (moved to another computer, or removed).
   * `no-storage`: this computer cannot protect the account's keys, so Connect cannot be on.
   */
  state: 'off' | 'on' | 'gone' | 'no-storage';
  /** `ready`: paired phones can reach this computer. `idle`: no phone is paired. */
  link: 'idle' | 'connecting' | 'ready' | 'offline';
  /** The relay asks for a subscription before it connects phones again. */
  needsPlan: boolean;
  /** What it asks for is the subscription of a Cadre account (`account.subscription`). Without this: one of its own. */
  needs?: 'account';
  phones: number;
  maxPhones: number;
  /** The open invitation. `joined`: a phone scanned it. The last three have ended. */
  pairing?: 'waiting' | 'joined' | 'tampered' | 'expired' | 'failed';
}

/** What the QR panel shows. The text holds the pairing secret: draw it, never log, copy or store it. */
export interface ConnectInvitation {
  qr: string;
  expiresAt: string;
}

export interface ConnectPlan {
  access: 'free' | 'active' | 'inactive' | 'pending' | 'unavailable';
  /** Milliseconds since the epoch. */
  until?: number;
  /** Where it was bought, and so where it is cancelled. Absent from a relay that does not say. */
  store?: 'app_store' | 'play_store' | 'rc_billing';
  /** As in `ConnectStatus`. */
  needs?: 'account';
}

/** A phone that sent a valid code and waits for the desktop to compare words (ob-pair step 3). */

export interface PendingPairing {
  connect?: true;
  pairingId: string;
  deviceName: string;
  kind: 'installed-app' | 'browser';
  /** Three words shown on both screens. */
  words: string[];
  expiresAt: string;
}

/** The pairing QR for the user's own connection. Wire format: every iPhone build reads it. */
export const PAIRING_QR = { version: '1', secretBytes: 16 } as const;

/** One invitation for one phone. A new one replaces it, whichever kind it is. */
export interface PairingInvitation {
  /** Holds the one-time secret: draw it, never log, copy or store it. */
  qr?: string;
  /** Asked for by hand, for a phone that cannot scan. Never beside a QR: a short code is easier to guess. */
  typed?: { address: string; code: string };
  expiresAt: string;
}

export interface PairedDevice {
  id: string;
  name: string;
  kind: 'installed-app' | 'browser';
  createdAt: string;
  lastSeenAt?: string;
  push: boolean;
  notificationsAllowed?: boolean;
  revokePending?: boolean;
  /** Only on phones paired through the managed relay. */
  connect?: ConnectAccess;
  connected: boolean;
}

/* ---------------- skills (D26) ---------------- */

export interface SkillInfo {
  name: string;
  description: string;
  scope: 'user' | 'repo';
  path: string;
  /** Repo skill declaring `allowed-tools` pre-approves tools in Claude: flag it (st-skills). */
  allowedTools?: string[];
  /** Agent CLIs that pick this skill up, by `ProviderId` (Claude only via a link; the others read `.agents/skills`). */
  linkedInto: string[];
  /** Claude's `.claude/skills/<name>` for this skill: `linked` (ours), `missing`, `conflict` (a real folder or other link is there), `n/a` (user-level skills of other folders). */
  claude: 'linked' | 'missing' | 'conflict';
  /** Human-readable problems: no description, name does not match the folder, a duplicate name in another scope. */
  problems?: string[];
  /** Other skill (by scope) that shares this name: collisions resolve differently per CLI (research/skills.md). */
  duplicateOf?: 'user' | 'repo';
  /**
   * Where it lives. Absent: the shared `.agents/skills` folder. `claude`: Claude Code's own
   * `.claude/skills` (only Claude reads it). `plugin`: comes with a Claude Code plugin.
   */
  source?: 'claude' | 'plugin';
  /** For `source: 'plugin'`: the plugin's name (Claude calls the skill `/<plugin>:<name>`). */
  plugin?: string;
}

/** AGENTS.md is canonical; CLAUDE.md and GEMINI.md should import it (D26). */
export interface InstructionFileInfo {
  file: 'AGENTS.md' | 'CLAUDE.md' | 'GEMINI.md';
  exists: boolean;
  /** `canonical` for AGENTS.md, `imports` when the file imports it, `own-text` when it does not, `missing` otherwise. */
  state: 'canonical' | 'imports' | 'own-text' | 'missing';
  /** A proposed change, as a unified diff, when `own-text`/`missing` can be fixed by appending the import line. */
  fix?: string;
}

/** A repository found by scanning the usual code folders (ob-repo "Found nearby"). */
export interface DiscoveredRepo {
  path: string;
  name: string;
  branch?: string;
  dirty?: number;
}

/* ---------------- settings ---------------- */

export type ThemePref = 'system' | 'dark' | 'light';

export const DEFAULT_DESKTOP_THEME: ThemePref = 'dark';

export function parseThemePref(value: unknown, fallback: ThemePref = DEFAULT_DESKTOP_THEME): ThemePref {
  return value === 'dark' || value === 'light' || value === 'system' ? value : fallback;
}

export interface AgentBackendSettings {
  enabled: boolean;
  /** Override the launch command (else found on PATH). */
  command?: string;
  defaultMode?: ApprovalMode;
  defaultModel?: string;
  defaultEffort?: string;
}

export type WhileWorking = 'interrupt' | 'queue';

export interface Settings {
  prompts: Record<PromptKey, AssistantPrompt>;
  whileWorking: WhileWorking;
  /** false until the first-run flow (ob-*) has been finished or skipped. */
  onboarded: boolean;
  /** Desktop analytics preference. Absent until the person answers. */
  shareAnalytics?: boolean;
  /**
   * The in-app "Getting started" checklist (D42): hidden for good once dismissed. `reviewed`/`previewed` record
   * the two steps only a visit shows; the others are read from live state.
   */
  checklist: { dismissed: boolean; reviewed: boolean; previewed: boolean };
  theme: ThemePref;
  /** App default approval mode (D34). */
  defaultMode: ApprovalMode;
  perProviderMode: Partial<Record<ProviderId, ApprovalMode>>;
  /** Harness a new session starts on (null: the last one used, else the first installed). */
  defaultProvider: ProviderId | null;
  /** Model a new session starts on per harness (missing: the CLI's own default). */
  defaultModels: Partial<Record<ProviderId, string>>;
  /** Reasoning effort a new session starts on per harness (missing: the CLI's own default). */
  defaultEfforts: Partial<Record<ProviderId, string>>;
  backends: Partial<Record<BackendId, AgentBackendSettings>>;
  /** Usage warn threshold in percent (NOTES §5 q8). */
  usageWarnPct: number;
  /** Off: nothing turns amber near a limit and the hub does not tell agents about it. */
  usageWarn: boolean;
  /**
   * Minutes an agent may sit idle before its CLI process is closed to free memory (0: never). The chat stays
   * and the next message resumes the CLI.
   */
  idleSleepMin: number;
  /**
   * Memory in MB one agent's processes (its CLI and everything it started) may use before the CLI is
   * restarted when idle; a working agent over twice this is told to stop what it does not need (0: no limit).
   */
  memoryLimitMb: number;
  /**
   * Memory in MB one working agent's processes may use before all of them are stopped and the agent is
   * restarted with the same conversation (0: no such limit). Apart from this limit, when the computer
   * itself is critically short on memory the largest working agent is restarted.
   */
  memoryStopMb: number;
  /** Resume top-level sessions two minutes after their provider usage limit resets. */
  autoResumeParents: boolean;
  /** Missing providers have no cap. */
  providerConcurrency: Partial<Record<ProviderId, number>>;
  hub: {
    maxDepth: number;
    /** Running children per parent session. */
    maxRunningChildren: number;
    /** Running hub sessions under one top-level session, all depths. */
    maxRunningTotal: number;
    /** Active hub children across all session trees. */
    maxActive: number;
    /** Archive a hub child (stop its CLI, list it under Archived) once it has finished its task. */
    autoArchive: boolean;
    /**
     * Owner override of D33 (2026-12-10, see DECISIONS D39): an orchestrating agent may start Kimi
     * sessions and answer their permission requests without the user. Kimi's membership terms say
     * interactive personal use only, so this risks the Kimi account. Off by default.
     */
    kimiAgentApproval: boolean;
  };
  /** Where new worktrees go: sibling folder `../<repo>.wt/` by default (NOTES §5 q12). */
  worktreeRoot: 'sibling' | string;
  remote: {
    provider: RemoteProviderId | null;
    /** The configured provider to use when remote access is switched back on. */
    lastProvider?: RemoteProviderId;
    hostname?: string;
    accessEmail?: string;
    /** Owner-hosted, content-blind APNs relay (D118). */
    pushRelayUrl: string;
    /**
     * Open the app when the user logs in to the computer, while remote access is on: after a restart the
     * phone gets its access back without anyone at the desk. Missing: yes.
     */
    openAtLogin?: boolean;
  };
}

/* ---------------- app ---------------- */

export type ClientRole = 'desktop' | 'device';

export interface AppInfo {
  name: string;
  version: string;
  protocol: number;
  platform: 'darwin' | 'win32' | 'linux' | string;
  role: ClientRole;
  hostname: string;
  dev: boolean;
  /**
   * Connect only: what this caller may do on this route, as the desktop decided it. Absent for the desktop and for
   * self-managed devices. Presentation only — the desktop enforces the scope on every request regardless.
   */
  connect?: ConnectAccess;
}
