import { type FSWatcher, watch } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { SessionRegistry } from '../sessions/registry.ts';
import { parseClaudeStatusLine } from './claude-statusline.ts';
import type { UsageStore } from './store.ts';

const DEBOUNCE_MS = 100;
const FILE = /^([A-Za-z0-9_-][A-Za-z0-9._-]*)\.json$/;

export function claudeDropDir(dataDir: string): string {
  return path.join(dataDir, 'usage', 'claude');
}

/**
 * Watches `<dataDir>/usage/claude/` where the status-line shim drops one `<sessionId>.json` per
 * session. Malformed files are ignored; files of sessions the registry does not know yet are read
 * but only count once the session exists (the store checks). A file goes with its session.
 */
export class ClaudeStatusLineWatcher {
  #dir: string;
  #store: UsageStore;
  #sessions: Pick<SessionRegistry, 'get'>;
  #watcher: FSWatcher | null = null;
  #stopped = false;
  #timers = new Map<string, NodeJS.Timeout>();

  constructor(dataDir: string, store: UsageStore, sessions: Pick<SessionRegistry, 'get'>) {
    this.#dir = claudeDropDir(dataDir);
    this.#store = store;
    this.#sessions = sessions;
  }

  async start(): Promise<void> {
    await mkdir(this.#dir, { recursive: true, mode: 0o700 });
    await chmod(this.#dir, 0o700).catch(() => {});
    if (this.#stopped) return;
    try {
      this.#watcher = watch(this.#dir, { persistent: false }, (_ev, name) => {
        if (name) this.#schedule(name.toString());
      });
      this.#watcher.on('error', () => {});
      this.#watcher.unref();
    } catch {
      // No watcher (exotic fs): `usage.refresh` still rescans.
    }
    await this.rescan();
  }

  /** Read every drop file once (startup and `usage.refresh`). */
  async rescan(): Promise<void> {
    const names = await readdir(this.#dir).catch(() => [] as string[]);
    await Promise.all(names.map((n) => this.#read(n)));
  }

  /** The session was deleted. */
  async forget(sessionId: string): Promise<void> {
    const name = `${sessionId}.json`;
    if (FILE.test(name)) await rm(path.join(this.#dir, name), { force: true }).catch(() => {});
  }

  #schedule(name: string): void {
    if (!FILE.test(name)) return;
    clearTimeout(this.#timers.get(name));
    const t = setTimeout(() => {
      this.#timers.delete(name);
      void this.#read(name);
    }, DEBOUNCE_MS);
    t.unref();
    this.#timers.set(name, t);
  }

  async #read(name: string): Promise<void> {
    const m = FILE.exec(name);
    if (!m) return;
    const sessionId = m[1]!;
    const file = path.join(this.#dir, name);
    try {
      const [text, st] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
      if (this.#stopped) return;
      const report = parseClaudeStatusLine(JSON.parse(text));
      if (!report) return;
      // The backend comes from the registry when the session exists; until then it is assumed native.
      const backend = this.#sessions.get(sessionId)?.backend ?? 'claude-native';
      this.#store.report({ sessionId, provider: 'claude', backend }, report, {
        at: st.mtimeMs,
        needsSession: true,
      });
    } catch {
      // missing or malformed: ignore
    }
  }

  stop(): void {
    this.#stopped = true;
    this.#watcher?.close();
    this.#watcher = null;
    for (const t of this.#timers.values()) clearTimeout(t);
    this.#timers.clear();
  }
}
