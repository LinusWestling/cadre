import type { BackendId, ProviderId } from './agents.ts';

/* ---------------- tools per harness (profile menu → agent) ---------------- */

/** One MCP server a CLI will load, as its own config files declare it. */
export interface McpServerInfo {
  name: string;
  transport: 'stdio' | 'http' | 'sse' | 'unknown';
  /** Where it is declared, for the user: "~/.claude.json", ".mcp.json", "added by aieditor". */
  source: string;
  /**
   * app: aieditor adds it to every session; user: every repo; repo: this repository only;
   * plugin: comes with a CLI plugin; cloud: a claude.ai connector (configured on claude.ai, not on disk).
   */
  scope: 'app' | 'user' | 'repo' | 'plugin' | 'cloud';
  /** What it is, for a tooltip: the command it runs or the host it talks to (never arguments, env or headers). */
  detail?: string;
  /** The config turns it off (Gemini `excludeTools`/Claude `disabledMcpjsonServers` and the like). */
  disabled?: boolean;
  /** The harness's latest negotiated capabilities omit this transport. */
  skipped?: boolean;
}

export interface BuiltinTool {
  name: string;
  about: string;
}

export interface AgentToolsInfo {
  backend: BackendId;
  /** The CLI's built-in tools with what each does. From aieditor's table: no CLI lists them on request. */
  builtin: BuiltinTool[];
  mcp: McpServerInfo[];
  /** Config files that were read (shown as "Open config"); absolute paths. */
  configFiles: string[];
  /** Something could not be read, or is not known for this CLI yet. */
  note?: string;
}

/* ---------------- memory (profile menu → memory) ---------------- */

export const MEMORY_TYPES = ['user', 'feedback', 'project', 'reference', 'other'] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

/** One fact an agent saved (Claude Code's file-per-memory store for this repository). */
export interface MemoryEntry {
  /** File name inside the store, e.g. `commit-only-when-asked.md`. */
  id: string;
  provider: ProviderId;
  type: MemoryType;
  /** `name:` from the frontmatter, else the file name. */
  name: string;
  description: string;
  body: string;
  updatedAt: string;
}

export interface MemoryList {
  /** Absolute folder of the store (may not exist yet). */
  dir: string;
  memories: MemoryEntry[];
}

/** The fields safe to transfer from an existing CLI configuration to desktop review. */
export interface McpImportDraft {
  provider: 'codex' | 'claude' | 'gemini';
  source: string;
  scope: 'user' | 'repo';
  name: string;
  enabled: boolean;
  transport: 'stdio' | 'http' | 'sse';
  command?: string;
  url?: string;
  keys: string[];
  /** A matching endpoint or local invocation, including plugin-managed servers. Names only. */
  matchingServers: string[];
}
