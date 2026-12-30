/** Git (D10). */

import { z } from 'zod';
import type {
  ConflictFile,
  FileContent,
  GitActivity,
  GitBranch,
  GitCommit,
  GitDiffFile,
  GitMergePreview,
  GitOpResult,
  GitPullRequest,
  GitStash,
  GitStatus,
  GitTaskChecks,
  GitTaskResult,
} from '../domain/git.ts';
import { githubRepo, type PlanIssue } from '../domain/plan.ts';
import { def } from './def.ts';
import { gitRef, relPath, repoId, repoOnly, sessionId } from './schemas.ts';

const hunkSel = z.object({ path: relPath, hunkIds: z.array(z.string()).min(1) }).strict();

const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const reviewRevision = z.union([
  z.literal('index'),
  z.literal('conflict-base'),
  z.object({ commit: oid }).strict(),
  z.object({ base: gitRef }).strict(),
  z.object({ stash: z.number().int().nonnegative(), parent: z.boolean() }).strict(),
]);
const compare = z.object({ from: oid.nullable(), to: oid }).strict();

const revision = z.string().regex(/^[a-f0-9]{64}$/);
const pullRequest = z.object({ repoId, branch: gitRef, github: z.string().min(3).max(256) }).strict();

export const gitMethods = {
  /** Tracked changes in one file. No arbitrary revisions or untracked file reads. */
  'git.trackedDiff': def<GitDiffFile[]>()(
    z.strictObject({ repoId, sessionId: sessionId.optional(), path: relPath, staged: z.boolean() }),
    'device',
  ),
  'git.issueSource': def<string | null>()(z.object({ repoId }).strict(), 'desktop'),
  'git.cancelIssueSearch': def<null>()(z.strictObject({ searchId: z.uuid() }), 'desktop'),
  'git.listIssues': def<{ issues: PlanIssue[]; more: boolean }>()(
    z
      .object({
        searchId: z.uuid(),
        github: githubRepo,
        query: z.string().max(200),
        limit: z.int().min(1).max(200),
      })
      .strict(),
    'desktop',
  ),
  'git.task': def<GitTaskResult>()(z.object({ repoId, base: gitRef.optional() }).strict(), 'desktop'),
  'git.taskChecks': def<GitTaskChecks>()(
    z.union([
      z.object({ repoId, action: z.enum(['once', 'enable']), revision, trust: z.literal(true) }).strict(),
      z.object({ repoId, action: z.enum(['cancel', 'disable']) }).strict(),
    ]),
    'desktop',
  ),
  'git.pullRequest': def<GitPullRequest | null>()(pullRequest, 'desktop'),
  'git.createPullRequest': def<GitPullRequest>()(
    pullRequest.extend({
      revision,
      base: gitRef,
      title: z.string().trim().min(1).max(256),
      body: z.string().max(20_000),
      confirm: z.literal(true),
    }),
    'desktop',
  ),
  /** `peek`: a one-off look (a badge for another checkout) that does not start watching it. */
  'git.status': def<GitStatus>()(
    z.strictObject({ repoId, sessionId: sessionId.optional(), peek: z.boolean().optional() }),
    'device',
  ),
  /** List a base comparison without building every patch. */
  'git.diffList': def<Pick<GitDiffFile, 'path' | 'oldPath' | 'status'>[]>()(
    z.union([z.object({ repoId, base: gitRef }).strict(), z.object({ repoId, compare }).strict()]),
    'desktop',
  ),
  'git.diff': def<GitDiffFile[]>()(
    z
      .object({
        repoId,
        path: relPath.optional(),
        /** Literal file groups for progressive review. Include both names of a rename. */
        paths: z.array(relPath).min(1).max(64).optional(),
        compare: compare.optional(),
        staged: z.boolean().optional(),
        /** Diff vs a base ref (cr-vsbase). */
        base: gitRef.optional(),
        contextLines: z.number().int().min(0).max(100).optional(),
        /** Diff of one commit (or `stash@{n}`) against its first parent (cr-log, cr-stash). */
        commit: gitRef.optional(),
      })
      .strict()
      .refine((q) => !(q.path && q.paths))
      .refine(
        (q) => !q.compare || (q.base === undefined && q.commit === undefined && q.staged === undefined),
      ),
    'desktop',
  ),
  'git.stage': def<GitOpResult>()(
    z.object({ repoId, paths: z.array(relPath).optional(), hunks: z.array(hunkSel).optional() }).strict(),
    'desktop',
  ),
  'git.unstage': def<GitOpResult>()(
    z.object({ repoId, paths: z.array(relPath).optional(), hunks: z.array(hunkSel).optional() }).strict(),
    'desktop',
  ),
  'git.discard': def<GitOpResult>()(
    z.object({ repoId, paths: z.array(relPath).optional(), hunks: z.array(hunkSel).optional() }).strict(),
    'desktop',
  ),
  'git.commit': def<GitOpResult>()(
    z
      .object({
        repoId,
        message: z.string().min(1).max(20_000),
        amend: z.boolean().optional(),
        /** Merge-back stages the whole reviewed snapshot and verifies the new commit. */
        stageAllAtRevision: revision.optional(),
      })
      .strict()
      .refine((p) => !(p.stageAllAtRevision && p.amend)),
    'desktop',
  ),
  'git.fetch': def<GitOpResult>()(z.object({ repoId, remote: gitRef.optional() }).strict(), 'desktop'),
  'git.pull': def<GitOpResult>()(z.object({ repoId, ffOnly: z.boolean().optional() }).strict(), 'desktop'),
  'git.push': def<GitOpResult>()(
    z.object({ repoId, setUpstream: z.boolean().optional(), remote: gitRef.optional() }).strict(),
    'desktop',
  ),
  'git.branches': def<GitBranch[]>()(repoOnly, 'desktop'),
  'git.checkout': def<GitOpResult>()(z.object({ repoId, ref: gitRef }).strict(), 'desktop'),
  'git.branch.create': def<GitOpResult>()(
    z.object({ repoId, name: gitRef, from: gitRef.optional(), checkout: z.boolean().optional() }).strict(),
    'desktop',
  ),
  /** Delete a local branch. Without `force` git refuses a branch that is not merged (`git branch -d`). */
  'git.branch.delete': def<GitOpResult>()(
    z.object({ repoId, name: gitRef, force: z.boolean().optional() }).strict(),
    'desktop',
  ),
  'git.activity': def<GitActivity>()(
    z.object({ repoId, days: z.number().int().min(7).max(371) }).strict(),
    'desktop',
  ),
  'git.log': def<GitCommit[]>()(
    z
      .object({
        repoId,
        ref: gitRef.optional(),
        path: relPath.optional(),
        limit: z.number().int().min(1).max(500).optional(),
        skip: z.number().int().min(0).optional(),
        /** All branches instead of the current one (cr-log "All branches"). */
        all: z.boolean().optional(),
      })
      .strict(),
    'desktop',
  ),
  'git.reviewTypePaths': def<string[]>()(
    z.object({ repoId, path: relPath, revision: z.union([reviewRevision, z.literal('worktree')]) }).strict(),
    'desktop',
  ),
  /** Small text blobs for navigation. Index entries and historical paths never read the checkout. */
  'git.reviewSource': def<string | null>()(
    z
      .object({
        repoId,
        path: relPath,
        revision: reviewRevision,
      })
      .strict(),
    'desktop',
  ),
  'git.show': def<FileContent>()(z.object({ repoId, ref: gitRef, path: relPath }).strict(), 'desktop'),
  'git.stash.list': def<GitStash[]>()(repoOnly, 'desktop'),
  'git.stash.push': def<GitOpResult>()(
    z
      .object({ repoId, message: z.string().max(500).optional(), includeUntracked: z.boolean().optional() })
      .strict(),
    'desktop',
  ),
  'git.stash.pop': def<GitOpResult>()(
    z.object({ repoId, index: z.number().int().min(0) }).strict(),
    'desktop',
  ),
  'git.stash.apply': def<GitOpResult>()(
    z.object({ repoId, index: z.number().int().min(0) }).strict(),
    'desktop',
  ),
  'git.stash.drop': def<GitOpResult>()(
    z.object({ repoId, index: z.number().int().min(0) }).strict(),
    'desktop',
  ),
  'git.merge': def<GitOpResult>()(
    z.object({ repoId, ref: gitRef, expectedBranch: gitRef.optional() }).strict(),
    'desktop',
  ),
  'git.merge.preview': def<GitMergePreview>()(z.object({ repoId, ref: gitRef }).strict(), 'desktop'),
  'git.merge.abort': def<GitOpResult>()(repoOnly, 'desktop'),
  'git.conflicts': def<ConflictFile[]>()(repoOnly, 'desktop'),
  'git.resolve': def<GitOpResult>()(
    z
      .object({
        repoId,
        path: relPath,
        /** The resolved text (ignored with `remove` or `side`). */
        content: z.string().max(10_000_000),
        /** Resolve a modify/delete conflict by deleting the file (`content` is ignored). */
        remove: z.boolean().optional(),
        /** Take one side's version whole, byte for byte (binary files, "keep the file"); `content` is ignored. */
        side: z.enum(['ours', 'theirs']).optional(),
      })
      .strict(),
    'desktop',
  ),
} as const;
