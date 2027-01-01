import { randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describeCrashError } from '@aieditor/shared';
import {
  type CrashBuild,
  type CrashFiles,
  type CrashProcess,
  crashEvent,
  scrubCrashError,
  scrubCrashExit,
} from './crashEvent.ts';
import { type CrashTransport, createCrashTransport } from './crashTransport.ts';

const SESSION_LIMIT = 12;

/** Main owns authorization, rate limits and delivery. A new grant invalidates any in-flight local IPC. */
export function createCrashReporter(transport: CrashTransport | undefined, build: CrashBuild) {
  let choice: boolean | null = null;
  let generation = 0;
  let active: AbortController | undefined;
  const seen = new Set<string>();
  const listeners = new Set<(generation: number) => void>();

  function setChoice(next: boolean) {
    if (!transport || choice === next) return;
    choice = next;
    active?.abort();
    active = next ? new AbortController() : undefined;
    if (active) generation++;
    for (const listener of listeners) {
      try {
        listener(active ? generation : 0);
      } catch {
        // A window or daemon can disappear while consent changes.
      }
    }
  }

  function report(process: CrashProcess, at: unknown, scrub: () => ReturnType<typeof scrubCrashError>) {
    if (!active || at !== generation || !transport || seen.size >= SESSION_LIMIT) return;
    try {
      const values = scrub();
      if (!values.length) return;
      const key = JSON.stringify([process, values]);
      if (seen.has(key)) return;
      seen.add(key);
      transport(crashEvent(build, process, values), active.signal);
    } catch {
      // Reporting is best effort, including during a process failure.
    }
  }

  return {
    choice: () => (transport ? choice : undefined),
    generation: () => (active ? generation : 0),
    setChoice,
    subscribe(listener: (generation: number) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    capture(process: CrashProcess, at: unknown, error: unknown, files: CrashFiles) {
      report(process, at, () => scrubCrashError(error, files));
    },
    mainError(error: unknown, files: CrashFiles) {
      report('main', generation, () => scrubCrashError(describeCrashError(error), files));
    },
    exit(process: CrashProcess, reason: unknown, code: unknown) {
      report(process, generation, () => scrubCrashExit(reason, code));
    },
  };
}
export type CrashReporter = ReturnType<typeof createCrashReporter>;

async function readChoice(file: string): Promise<boolean | null> {
  try {
    const fd = await open(file, 'r');
    try {
      const bytes = Buffer.alloc(2);
      const { bytesRead } = await fd.read(bytes, 0, bytes.length, 0);
      if (bytesRead === 1 && (bytes[0] === 48 || bytes[0] === 49)) return bytes[0] === 49;
    } finally {
      await fd.close();
    }
  } catch {
    // Missing or unreadable consent is unanswered.
  }
  return null;
}

export async function desktopCrashReports(dsn: string | undefined, build: CrashBuild, userData: string) {
  const reporter = createCrashReporter(createCrashTransport(dsn), build);
  const file = path.join(userData, 'crash-reports');
  let pending = Promise.resolve();
  let revision = 0;
  if (reporter.choice() !== undefined) {
    const saved = await readChoice(file);
    if (saved !== null) reporter.setChoice(saved);
  }

  return {
    ...reporter,
    async saveChoice(enabled: boolean) {
      if (reporter.choice() === undefined) return;
      const request = ++revision;
      if (!enabled) reporter.setChoice(false);
      const write = pending.then(async () => {
        if (enabled && request !== revision) return;
        const temp = `${file}.${randomUUID()}.tmp`;
        try {
          // A failed attempt to write an opt-out should leave no previous opt-in on disk.
          if (!enabled) await rm(file, { force: true });
          await mkdir(userData, { recursive: true, mode: 0o700 });
          await writeFile(temp, enabled ? '1' : '0', { mode: 0o600, flag: 'wx', flush: true });
          await rename(temp, file);
          if (request === revision) reporter.setChoice(enabled);
        } catch {
          await rm(temp, { force: true }).catch(() => {});
          throw new Error('Could not save your crash report choice.');
        }
      });
      pending = write.catch(() => {});
      await write;
    },
  };
}
