/** Agents and sessions (D4, D5, D22, D34). */

import { z } from 'zod';
import type {
  AgentBackendInfo,
  BackendId,
  ChatItem,
  ExternalSession,
  ModelOption,
  RepoTaskSnapshot,
  SessionFileData,
  SessionSummary,
  TaskBoard,
} from '../domain/agents.ts';
import { TASK_LIMITS } from '../domain/agents.ts';
import { CONNECTOR_NAME_RE } from '../domain/connectors.ts';
import type { GitOpResult } from '../domain/git.ts';
import type { PreviewItem } from '../domain/system.ts';
import { def } from './def.ts';
import { approvalMode, backendId, effortId, empty, providerId, repoId, sessionId } from './schemas.ts';

/**
 * Longest user message (a pasted crash log). The daemon sends long ones to the agent as a file; at ~1 byte per
 * character this stays well under the WebSocket frame limit (server/ws.ts MAX_FRAME, 4 MiB).
 */
export const PROMPT_TEXT_MAX = 1_000_000;

const key = z.string().min(1).max(128);
const taskRef = z.strictObject({ repoId, taskId: key.optional(), revision: z.number().int().positive() });
const boardRevision = z.number().int().nonnegative();
const card = { taskId: key, revision: z.number().int().positive() };
const title = z.string().trim().min(1).max(TASK_LIMITS.title);
const criteria = z.array(
  z.strictObject({
    text: z.string().trim().min(1).max(TASK_LIMITS.text),
    met: z.boolean(),
    evidence: z.string().trim().max(TASK_LIMITS.evidence),
  }),
);
const content = { title, description: z.string().max(20000).optional(), criteria };
const destination = {
  columnId: key,
  boardRevision,
  beforeId: key.optional(),
  confirm: z.boolean().optional(),
};

export const sessionMethods = {
  /** `refresh` re-probes the CLIs instead of answering from the short cache. */
  'agents.list': def<AgentBackendInfo[]>()(z.object({ refresh: z.boolean().optional() }).strict(), 'device'),
  /**
   * Models a backend offers (composer agent picker, ag-new). Cached per backend; the first call may start
   * the CLI once in a scratch folder (ACP session/new). Empty when it can't tell (e.g. signed out).
   */
  'agents.models': def<ModelOption[]>()(
    z.object({ backend: backendId, refresh: z.boolean().optional() }).strict(),
    'device',
  ),
  /** Connect loads bounded pages in ID order, then applies live events and sorts by creation time. */
  'session.listPage': def<{ sessions: SessionSummary[]; next?: string }>()(
    z.strictObject({ after: sessionId.optional() }),
    'device',
  ),
  'session.list': def<SessionSummary[]>()(z.object({ repoId: repoId.optional() }).strict(), 'device'),
  'session.listTasks': def<RepoTaskSnapshot>()(empty, 'device'),
  'session.board': def<TaskBoard>()(z.strictObject({ repoId }), 'device'),
  'session.createBoardTask': def<{ taskId: string }>()(
    z.strictObject({
      repoId,
      ...content,
      criteria: criteria.max(TASK_LIMITS.criteria).optional(),
      sourceTodoId: key.optional(),
      sourceUrl: z
        .string()
        .url()
        .max(4096)
        .regex(/^https?:\/\//i)
        .optional(),
      operationId: key.optional(),
      columnId: key.optional(),
      boardRevision: boardRevision.optional(),
      confirm: z.boolean().optional(),
    }),
    'device',
  ),
  'session.changeBoard': def<null>()(
    z.strictObject({
      repoId,
      change: z.discriminatedUnion('kind', [
        z.strictObject({
          kind: z.literal('columns'),
          boardRevision,
          columns: z
            .array(z.strictObject({ id: key.optional(), name: z.string().trim().min(1).max(100) }))
            .min(2),
        }),
        z.strictObject({
          kind: z.literal('edit'),
          ...card,
          ...content,
          move: z.strictObject(destination).optional(),
          transfer: z.strictObject({ repoId, sourceRevision: boardRevision }).optional(),
        }),
        z.strictObject({ kind: z.literal('move'), ...card, ...destination }),
      ]),
    }),
    'device',
  ),
  'session.bindTask': def<SessionSummary>()(
    z.strictObject({
      repoId,
      ...card,
      sessionId,
      previousId: key.nullable(),
      start: z.boolean().optional(),
      boardRevision: boardRevision.optional(),
    }),
    'device',
  ),
  'session.archiveTask': def<null>()(taskRef, 'device'),
  'session.deleteArchivedTasks': def<null>()(
    z.strictObject({ tasks: z.array(taskRef).min(1), confirm: z.literal(true) }),
    'device',
  ),
  'session.restoreTask': def<null>()(taskRef, 'device'),
  /** Match the repository's taskRevision (zero before the first task). Only the daemon links chats. */
  'session.setTask': def<SessionSummary>()(
    z
      .object({
        sessionId,
        offerId: z.string().min(1).optional(),
        revision: z.number().int().nonnegative(),
        taskId: key.optional(),
        title,
        criteria: criteria.min(1),
        completed: z.boolean(),
      })
      .strict()
      // The daemon also checks the stored count. Merging legacy tasks can exceed the normal limit.
      .refine(({ revision, criteria }) => revision > 0 || criteria.length <= TASK_LIMITS.criteria),
    'device',
  ),
  'session.dismissTaskOffer': def<null>()(
    z.object({ sessionId, offerId: z.string().min(1) }).strict(),
    'device',
  ),
  'session.deleteTask': def<null>()(
    z
      .object({
        sessionId,
        taskId: key.optional(),
        revision: z.number().int().positive(),
        confirm: z.literal(true),
      })
      .strict(),
    'device',
  ),
  /**
   * A session's transcript. `since` is the `cursor` of an earlier answer: then `partial` is true and `items` holds
   * only what was added or changed after it, in transcript order (put each in by id). `partial` false: `items` is
   * the whole transcript, also when the cursor is unknown (the daemon restarted) or items were dropped since.
   */
  'session.get': def<{ summary: SessionSummary; items: ChatItem[]; cursor: string; partial: boolean }>()(
    z.object({ sessionId, since: z.string().max(100).optional() }).strict(),
    'device',
  ),
  /** Short-lived signed URL for an image attached to a message (item.images[].id). */
  'session.imageUrl': def<{ url: string }>()(
    z.object({ sessionId, imageId: z.string().regex(/^[\w-]+\.(png|jpe?g|gif|webp)$/) }).strict(),
    'device',
  ),
  /** Authorize a chat file and mint a short-lived URL for the browser's viewer. */
  'session.fileUrl': def<{
    url: string;
    desktopPath?: string;
    desktopPreview?: Pick<PreviewItem, 'kind' | 'size' | 'mtimeMs'>;
  }>()(z.object({ sessionId, path: z.string().min(1).max(8192) }).strict(), 'device'),
  /**
   * Connect has no HTTP: the bytes behind a URL that `session.imageUrl` or `session.fileUrl` minted, checked the
   * same way. Ask again from `offset + length of data` until that is `size`.
   */
  'session.fileData': def<SessionFileData>()(
    z.strictObject({ url: z.string().min(1).max(16_384), offset: z.int().min(0).optional() }),
    'device',
  ),
  'session.create': def<SessionSummary>()(
    z
      .object({
        repoId,
        taskStart: z
          .strictObject({
            ...card,
            boardRevision,
            externalMode: approvalMode.optional(),
            clientSendId: z.string().regex(/^[0-9a-f]{32}$/),
          })
          .optional(),
        provider: providerId,
        connectorScope: z
          .strictObject({
            automation: z.boolean(),
            names: z.array(z.string().regex(CONNECTOR_NAME_RE)).max(32),
          })
          .optional(),
        backend: backendId.optional(),
        mode: approvalMode.optional(),
        /** `main` checkout, a `new` worktree, or an existing worktree path. */
        worktree: z.union([z.literal('main'), z.literal('new'), z.object({ path: z.string() }).strict()]),
        title: z.string().max(200).optional(),
        model: z.string().max(100).optional(),
        effort: effortId.optional(),
        prompt: z.string().max(PROMPT_TEXT_MAX).optional(),
      })
      .strict(),
    'device',
  ),
  'session.prompt': def<null>()(
    z
      .object({
        clientSendId: z
          .string()
          .regex(/^[0-9a-f]{32}$/)
          .optional(),
        sessionId,
        text: z.string().min(1).max(PROMPT_TEXT_MAX),
        /** Attached images (base64, no data: prefix), sent to the agent as ACP image blocks. */
        images: z
          .array(
            z
              .object({
                mimeType: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
                data: z.string().min(1).max(14_000_000),
              })
              .strict(),
          )
          .max(5)
          .optional(),
      })
      .strict(),
    'device',
  ),
  'session.cancel': def<null>()(z.object({ sessionId }).strict(), 'device'),
  /**
   * Restart a stopped, crashed or signed-out session (resumes the CLI session where supported) and
   * resend the prompt that failed or was queued (ag-crash, ag-login, ag-rate "Retry now").
   */
  'session.retry': def<SessionSummary>()(z.object({ sessionId }).strict(), 'device'),
  /** Compatibility for cancelling drafts. Closes the CLI and archives the chat. */
  'session.close': def<null>()(z.object({ sessionId }).strict(), 'device'),
  /**
   * Archive (stop the CLI, keep the chat, list it under Archived) or unarchive a session.
   * Archiving takes its children along; prompting an archived session unarchives it.
   */
  'session.archive': def<SessionSummary>()(z.object({ sessionId, archived: z.boolean() }).strict(), 'device'),
  /**
   * Delete archived sessions for good (chat, images, pastes, and the CLI's own history of them), their children
   * too. Sessions that are not archived, or have an active session below them, are left alone. Returns how many
   * were removed, and the CLIs that could not erase their own copy.
   */
  'session.delete': def<{ deleted: number; keptBy: BackendId[] }>()(
    z.object({ sessionIds: z.array(sessionId).min(1).max(5000), confirm: z.literal(true) }).strict(),
    'desktop',
  ),
  'session.setMode': def<SessionSummary>()(
    /** Switching to yolo needs `confirmYolo: true` (ag-yolo-confirm): enforced in the daemon. */
    z
      .object({
        sessionId,
        mode: approvalMode,
        confirmYolo: z.boolean().optional(),
        force: z.boolean().optional(),
      })
      .strict(),
    'device',
  ),
  /** Send a queued or stopped message now, or discard a stopped message. */
  'session.unsent': def<null>()(
    z.object({ sessionId, itemId: z.string(), action: z.enum(['send', 'discard']) }).strict(),
    'device',
  ),
  /** Switch a session's reasoning effort (`AgentBackendInfo.effortSwitch`); a stopped session uses it on restart. */
  'session.setEffort': def<SessionSummary>()(
    z.object({ sessionId, effort: effortId, force: z.boolean().optional() }).strict(),
    'device',
  ),
  /** Switch a running session's model, where the backend supports it (`AgentBackendInfo.modelSwitch`). */
  'session.setModel': def<SessionSummary>()(
    z.object({ sessionId, model: z.string().min(1).max(100), force: z.boolean().optional() }).strict(),
    'device',
  ),
  'session.revertEdit': def<GitOpResult>()(
    z.object({ sessionId, toolCallId: z.string() }).strict(),
    'desktop',
  ),
  'session.external.list': def<ExternalSession[]>()(
    z.object({ repoId, backend: backendId }).strict(),
    'desktop',
  ),
  'session.resume': def<SessionSummary>()(
    z.object({ repoId, backend: backendId, externalId: z.string().min(1).max(200) }).strict(),
    'desktop',
  ),
} as const;
