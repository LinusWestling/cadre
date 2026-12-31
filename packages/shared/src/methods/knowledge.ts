/** What a harness knows: its tools and the saved memories. */
import { z } from 'zod';
import type { AgentToolsInfo, McpImportDraft, MemoryList } from '../domain/knowledge.ts';
import { MEMORY_TYPES } from '../domain/knowledge.ts';
import { def } from './def.ts';
import { backendId, repoId, repoOnly } from './schemas.ts';

/** A memory file in an agent's store: a plain `.md` name, never the index (MEMORY.md) or a path. */
const memoryId = z
  .string()
  .regex(/^[\w][\w.-]{0,99}\.md$/, 'not a memory file')
  .refine((s) => s.toLowerCase() !== 'memory.md', 'not a memory file');

export const knowledgeMethods = {
  /** What a harness can use: its built-in tools and the MCP servers its own config files declare (read-only). */
  'agents.tools': def<AgentToolsInfo>()(
    z.object({ backend: backendId, repoId: repoId.optional() }).strict(),
    'desktop',
  ),
  /** Read existing CLI configurations for desktop review. Never exposes credential values or raw arguments. */
  'agents.mcpImport': def<McpImportDraft[]>()(z.object({ repoId: repoId.optional() }).strict(), 'desktop'),
  /** The memories agents saved for this repository (Claude Code's per-project memory store). */
  'memory.list': def<MemoryList>()(repoOnly, 'desktop'),
  /** Create (no id) or rewrite one memory; the store's MEMORY.md index is kept in step. */
  'memory.save': def<MemoryList>()(
    z
      .object({
        repoId,
        id: memoryId.optional(),
        type: z.enum(MEMORY_TYPES),
        name: z.string().trim().min(1).max(120),
        description: z.string().max(500),
        body: z.string().max(20_000),
      })
      .strict(),
    'desktop',
  ),
  'memory.delete': def<MemoryList>()(z.object({ repoId, id: memoryId }).strict(), 'desktop'),
  /** Copy a memory into the repo's AGENTS.md (under "Shared memory"), which every agent reads. */
  'memory.share': def<{ file: string }>()(z.object({ repoId, id: memoryId }).strict(), 'desktop'),
} as const;
