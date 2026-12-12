import {
  HUB_LIMITS,
  PROVIDERS,
  type ProviderId,
  type SessionState,
  type SessionSummary,
} from '@aieditor/shared';

/**
 * Hub spawn policy (D24, D33; ARCHITECTURE §4.4). Pure functions, so every rule has a unit test.
 * The daemon decides; agent-side permission prompts are irrelevant (they vary by CLI and can be
 * auto-allowed). The policy is re-evaluated when a human approves.
 */

export interface HubLimits {
  maxDepth: number;
  /** Running children per parent session. */
  maxRunningChildren: number;
  /** Running hub sessions under one top-level session, all depths. */
  maxRunningTotal: number;
  /** Unarchived live hub sessions across every tree. */
  maxActive?: number;
}

/** Settings may lower the limits (ag-auto popover) but never raise them past HUB_LIMITS. */
export function effectiveLimits(fromSettings: Partial<HubLimits> | undefined): HubLimits {
  const depth = Math.trunc(fromSettings?.maxDepth ?? HUB_LIMITS.maxDepth);
  const kids = Math.trunc(fromSettings?.maxRunningChildren ?? HUB_LIMITS.maxRunningChildren);
  const total = Math.trunc(fromSettings?.maxRunningTotal ?? HUB_LIMITS.maxRunningTotal);
  return {
    ...(fromSettings?.maxActive !== undefined
      ? { maxActive: clamp(fromSettings.maxActive, 1, HUB_LIMITS.maxActive) }
      : {}),
    maxDepth: clamp(depth, 1, HUB_LIMITS.maxDepth),
    maxRunningChildren: clamp(kids, 1, HUB_LIMITS.maxRunningChildren),
    maxRunningTotal: clamp(total, 1, HUB_LIMITS.maxRunningTotal),
  };
}
const clamp = (n: number, lo: number, hi: number) =>
  Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : hi;

/** States in which a child still counts against the running limits. */
const LIVE: ReadonlySet<SessionState> = new Set(['starting', 'running', 'waiting', 'idle']);

/**
 * A hub child counts as running until it stops, sends its final report, finishes its task turn
 * (the hub marks it finished) or is archived. An idle child that has not finished yet still
 * holds a CLI and may be prompted again, so it counts.
 */
export function isRunningChild(c: SessionSummary, finished: ReadonlySet<string>): boolean {
  return c.origin === 'hub' && LIVE.has(c.state) && !c.archived && !finished.has(c.id);
}

export function countRunningChildren(children: SessionSummary[], finished: ReadonlySet<string>): number {
  return children.filter((c) => isRunningChild(c, finished)).length;
}

export const KIMI_REASON = 'Kimi membership: interactive use only';
export const DEPTH_REASON = (max: number) => `Spawn depth limit reached (max depth ${max})`;
export const LIMIT_REASON = (n: number, max: number) => `Limit reached: ${n} of ${max} children running`;
export const TREE_LIMIT_REASON = (n: number, max: number) =>
  `Limit reached: ${n} of ${max} sessions running in this tree`;
export const NO_AUTO_REASON = 'Auto-delegate is off for this session';

export interface SpawnCheckInput {
  parent: Pick<SessionSummary, 'depth' | 'autoDelegate'> & Partial<Pick<SessionSummary, 'mode'>>;
  provider: ProviderId;
  /** Parent's running children right now, including approved spawns still starting. */
  runningChildren: number;
  /** Running hub sessions in the parent's whole tree, including spawns still starting. Default 0. */
  treeRunning?: number;
  limits: HubLimits;
  active?: number;
  providerRunning?: number;
  providerCap?: number;
  /** Owner override of D33 (settings.hub.kimiAgentApproval): Kimi follows the same rules as the others. */
  kimiAgentApproval?: boolean;
}

export interface SpawnDecision {
  /** False: refused outright, no approval card (depth limit is hard, D24 "max depth 2"). */
  allowed: boolean;
  /** True: auto-delegate may start it without asking. */
  autoApprovable: boolean;
  /** Why a human is needed, or why it is refused. The first applicable rule wins. */
  reason?: string;
  limitReached: boolean;
  hardLimit?: boolean;
  /** Depth the child would get. */
  depth: number;
}

const FREE_SLOT = 'Archive a finished child or stop a session to free a slot.';

function hardLimitReason(i: SpawnCheckInput): string | null {
  if (i.providerCap !== undefined && (i.providerRunning ?? 0) >= i.providerCap)
    return `${PROVIDERS[i.provider].label} session cap is full (${i.providerRunning}/${i.providerCap}). ${FREE_SLOT}`;
  if (i.limits.maxActive !== undefined && (i.active ?? 0) >= i.limits.maxActive)
    return `Global active sub-agent cap is full (${i.active}/${i.limits.maxActive}). ${FREE_SLOT}`;
  return null;
}

function limitReason(i: SpawnCheckInput): string | null {
  if (i.runningChildren >= i.limits.maxRunningChildren)
    return LIMIT_REASON(i.runningChildren, i.limits.maxRunningChildren);
  const tree = i.treeRunning ?? 0;
  if (tree >= i.limits.maxRunningTotal) return TREE_LIMIT_REASON(tree, i.limits.maxRunningTotal);
  return null;
}

/** True when a new child of this parent would have to wait for a free slot. */
export function atLimit(i: Pick<SpawnCheckInput, 'runningChildren' | 'treeRunning' | 'limits'>): boolean {
  return i.runningChildren >= i.limits.maxRunningChildren || (i.treeRunning ?? 0) >= i.limits.maxRunningTotal;
}

/**
 * The parent delegates without asking: auto-delegate is on, or it runs in Yolo (the user chose no
 * prompts for this work). Limits, depth and the Kimi rule still apply either way.
 */
export function delegates(parent: SpawnCheckInput['parent']): boolean {
  return parent.autoDelegate || parent.mode === 'yolo';
}

export function checkSpawn(i: SpawnCheckInput): SpawnDecision {
  const depth = i.parent.depth + 1;
  const hard = hardLimitReason(i);
  const limit = hard ?? limitReason(i);
  const limitReached = limit !== null;
  if (depth > i.limits.maxDepth) {
    return {
      allowed: false,
      autoApprovable: false,
      reason: DEPTH_REASON(i.limits.maxDepth),
      limitReached,
      depth,
    };
  }
  if (hard)
    return { allowed: true, autoApprovable: false, reason: hard, limitReached, hardLimit: true, depth };
  // Order matters for the reason shown on the card: Kimi first (D33), then the limit, then the toggle.
  if (i.provider === 'kimi' && !i.kimiAgentApproval)
    return { allowed: true, autoApprovable: false, reason: KIMI_REASON, limitReached, depth };
  if (limit !== null) return { allowed: true, autoApprovable: false, reason: limit, limitReached, depth };
  if (!delegates(i.parent))
    return { allowed: true, autoApprovable: false, reason: NO_AUTO_REASON, limitReached, depth };
  return { allowed: true, autoApprovable: true, limitReached, depth };
}

/**
 * Auto-delegate on (or Yolo) and the only thing in the way is a full slot: the hub queues the spawn by
 * itself (it starts as soon as a child finishes) instead of asking. Never for Kimi (D33).
 */
export function autoQueueable(i: SpawnCheckInput): boolean {
  const d = checkSpawn(i);
  return (
    d.allowed && d.limitReached && delegates(i.parent) && (i.provider !== 'kimi' || !!i.kimiAgentApproval)
  );
}

export interface ApprovalCheckInput extends SpawnCheckInput {
  /** The card the human saw already said the limit was reached ("Start anyway, this once"). */
  sawLimit: boolean;
}

/**
 * Re-check after a human approves (§4.4). Depth is always enforced. The running limits may only
 * be passed when the human saw them on the card; if a limit was reached in the meantime, the
 * approval is refused so the card can update and ask again.
 */
export function checkApproval(
  i: ApprovalCheckInput,
): { ok: true } | { ok: false; reason: string; limitReached: boolean } {
  const d = checkSpawn(i);
  if (!d.allowed) return { ok: false, reason: d.reason ?? 'refused', limitReached: d.limitReached };
  if (d.hardLimit || (d.limitReached && !i.sawLimit)) {
    return { ok: false, reason: hardLimitReason(i) ?? limitReason(i) ?? 'Limit reached', limitReached: true };
  }
  return { ok: true };
}
