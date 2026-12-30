import { execFile } from 'node:child_process';
import { readlink, realpath } from 'node:fs/promises';
import { request } from 'node:http';
import path from 'node:path';
import { projectParents } from '../../core/paths.ts';
import { windowsListeners } from './windows.ts';

/** A TCP port something is listening on, with the process that owns it. */
export interface Listener {
  pid: number;
  /** Short process name, as lsof reports it. */
  name: string;
  port: number;
  /** Where to reach it from this machine: 127.0.0.1, ::1 or the specific address it bound. */
  host: string;
}

export interface DetectedServer extends Listener {
  /** Process birth time when available, to distinguish a reused listener PID. */
  started?: string;
  /** Full command line, for the label. */
  command: string;
  /** The process's working directory: inside a root or up to three levels above the selected folder, unless an agent of the workspace started it. */
  cwd: string;
}

/**
 * A non-zero exit still yields its output (lsof exits 1 when nothing listens). A tool that cannot
 * run at all (missing, EPERM in a sandbox) or did not finish in time rejects, so the caller can say detection is degraded.
 */
const run = (cmd: string, args: string[], env = process.env) =>
  new Promise<string>((resolve, reject) => {
    execFile(cmd, args, { timeout: 4000, maxBuffer: 4 << 20, env }, (e, out) => {
      if (e && (e.killed || (typeof e.code === 'string' && !out))) reject(e);
      else resolve(String(out ?? ''));
    });
  });

/** `*:5173`, `127.0.0.1:5173`, `[::1]:5173`, `[::]:5173` → where to connect. */
export function parseAddress(n: string): { host: string; port: number } | null {
  const m = /^(?:\[([^\]]*)\]|([^:]*)):(\d+)$/.exec(n);
  if (!m) return null;
  const port = Number(m[3]);
  if (!port) return null;
  const v6 = m[1];
  if (v6 !== undefined) return { host: v6 === '::' || v6 === '' ? '::1' : v6, port };
  const v4 = m[2] ?? '';
  return { host: v4 === '*' || v4 === '0.0.0.0' || v4 === '' ? '127.0.0.1' : v4, port };
}

/** Parses `lsof -nP -iTCP -sTCP:LISTEN -Fpcn`: one listener per pid and port. */
export function parseLsofListen(out: string): Listener[] {
  const seen = new Map<string, Listener>();
  let pid = 0;
  let name = '';
  for (const line of out.split('\n')) {
    const tag = line[0];
    const v = line.slice(1);
    if (tag === 'p') pid = Number(v);
    else if (tag === 'c') name = v;
    else if (tag === 'n' && pid) {
      const a = parseAddress(v);
      if (!a) continue;
      const k = `${pid}:${a.port}`;
      const prev = seen.get(k);
      // Prefer IPv4 loopback when it listens on both.
      if (!prev || (prev.host !== '127.0.0.1' && a.host === '127.0.0.1')) seen.set(k, { pid, name, ...a });
    }
  }
  return [...seen.values()];
}

async function listeners(): Promise<Listener[]> {
  return parseLsofListen(await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn']));
}

/**
 * lsof prints bytes outside ASCII as `\xc3\xa5` when there is no UTF-8 locale, as in an app opened from the
 * Finder, and a backslash in a name as two.
 */
export const unescapeLsof = (s: string): string =>
  s.replace(/\\\\|(?:\\x[0-9a-f]{2})+/gi, (m) =>
    m === '\\\\' ? '\\' : Buffer.from(m.replaceAll('\\x', ''), 'hex').toString('utf8'),
  );

async function cwds(pids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!pids.length) return out;
  if (process.platform === 'linux') {
    await Promise.all(
      pids.map(async (p) => {
        const c = await readlink(`/proc/${p}/cwd`).catch(() => null);
        if (c) out.set(p, c);
      }),
    );
    return out;
  }
  let pid = 0;
  for (const line of (await run('lsof', ['-a', '-p', pids.join(','), '-d', 'cwd', '-Fpn'])).split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'n' && pid) out.set(pid, unescapeLsof(line.slice(1)));
  }
  return out;
}

interface Proc {
  command: string;
  /** As `ps` prints it under LC_ALL=C, with single spaces: the pid and this name one process. */
  started: string;
}

async function processes(pids: number[]): Promise<Map<number, Proc>> {
  const out = new Map<number, Proc>();
  if (!pids.length) return out;
  const ps = await run('ps', ['-o', 'pid=,lstart=,args=', '-p', pids.join(',')], {
    ...process.env,
    LC_ALL: 'C',
  });
  for (const line of ps.split('\n')) {
    const m = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s*(.*)$/.exec(line);
    if (m) out.set(Number(m[1]), { started: (m[2] ?? '').replace(/\s+/g, ' '), command: m[3] ?? '' });
  }
  return out;
}

/**
 * The coding agents themselves listen on loopback (Claude's IDE bridge answers HTTP), and they run
 * in the repo: never a dev server.
 */
const AGENT =
  /^(claude|codex|gemini|kimi|mcode|grok|muse|copilot|vibe-acp|qwen|opencode|cursor-agent)(\.(js|mjs|exe))?$/i;
export function isAgentProcess(name: string, command: string): boolean {
  if (AGENT.test(name)) return true;
  const [first = '', second = ''] = command.match(/"[^"]*"|\S+/g) ?? [];
  const base = (s: string) => path.win32.basename(s.replaceAll('"', ''));
  if (AGENT.test(base(first))) return true;
  return /^(node(js)?|bun|deno)(\.exe)?$/i.test(base(first)) && AGENT.test(base(second));
}

/**
 * Is `port` this process's debugger port? A browser's or Node's answers HTTP, but there is no page on it to
 * preview. Only that port: the same process may serve pages on another.
 */
export function isDebugPort(command: string, port: number): boolean {
  const words = command.replaceAll('"', '').split(/\s+/);
  const value = (flag: string): string | undefined => {
    const i = words.findIndex((w) => w === flag || w.startsWith(`${flag}=`));
    return i < 0 ? undefined : words[i] === flag ? words[i + 1] : words[i]?.slice(flag.length + 1);
  };
  /** `9300`, `127.0.0.1:9300`, `[::1]:9300` */
  const portOf = (v: string | undefined) => Number(/(?:^|:)(\d+)$/.exec(v ?? '')?.[1] ?? Number.NaN);
  const remote = portOf(value('--remote-debugging-port'));
  // 0: the browser picked a free port itself, and it listens on no other.
  if (remote === port || remote === 0) return true;
  const inspect = words.find((w) => /^--inspect(-brk|-wait)?(=|$)/.test(w));
  if (!inspect) return false;
  const own = portOf(inspect.split('=')[1]);
  const set = portOf(value('--inspect-port') ?? value('--debug-port'));
  return port === (Number.isNaN(own) ? (Number.isNaN(set) ? 9229 : set) : own);
}

export function inside(dir: string, roots: string[]): boolean {
  // macOS may spell the same `å` as one character or as two. Elsewhere those are two different folders.
  const same = (p: string) =>
    process.platform === 'darwin'
      ? p.normalize()
      : process.platform === 'win32'
        ? path.resolve(p).toLowerCase()
        : p;
  const d = same(dir);
  // Accept a listener in a direct ancestor of the selected folder. Never add that
  // ancestor as a search root, which would include unrelated sibling projects.
  const selected = roots[0];
  if (selected && projectParents(selected).some((parent) => d === same(parent))) return true;
  return roots.some((root) => {
    const r = same(root);
    return d === r || d.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
  });
}

/** Does it answer HTTP at all (any status)? Databases and the like don't. */
export function answersHttp(host: string, port: number, timeoutMs = 1200): Promise<boolean> {
  return new Promise((resolve) => {
    const req = request({ host, port, path: '/', method: 'GET', timeout: timeoutMs }, (res) => {
      res.resume();
      req.destroy();
      resolve(true);
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
    // A long wait for a slow server must not keep the process alive.
    req.on('socket', (s) => s.unref());
    req.end();
  });
}

/** How long one scan waits for an answer, and how long a slow server gets to give its first one. */
const SCAN_WAIT_MS = 1_200;
const FIRST_ANSWER_MS = 60_000;

/**
 * Listeners that answered HTTP (`true`) or are still being asked. A dev server may compile its first page for
 * many seconds: the question stays open past the scan that asked it, and a later scan lists the server.
 */
const answers = new Map<string, true | Promise<boolean>>();
const answerKey = (l: DetectedServer) => `${l.started ?? ''} ${l.pid} ${l.host} ${l.port}`;

async function isWebServer(l: DetectedServer): Promise<boolean> {
  const k = answerKey(l);
  let a = answers.get(k);
  if (a === true) return true;
  if (!a) {
    a = answersHttp(l.host, l.port, FIRST_ANSWER_MS).then((yes) => {
      // Not (yet) a web server: ask again at the next scan.
      if (yes) answers.set(k, true);
      else answers.delete(k);
      return yes;
    });
    answers.set(k, a);
  }
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), SCAN_WAIT_MS);
  });
  return Promise.race([a, late]).finally(() => clearTimeout(timer));
}

async function unixListeners(skip: { pids: Set<number>; ports: Set<number> }): Promise<DetectedServer[]> {
  const listening = await listeners();
  const all = listening.filter((l) => !skip.pids.has(l.pid) && !skip.ports.has(l.port));
  const pids = [...new Set(all.map((l) => l.pid))];
  const [dirs, procs] = await Promise.all([cwds(pids), processes(pids)]);
  return all.map((l) => ({
    ...l,
    command: procs.get(l.pid)?.command || l.name,
    cwd: dirs.get(l.pid) ?? '',
    started: procs.get(l.pid)?.started,
  }));
}

/**
 * Web servers started outside the Dev server tab (an agent's `npm run dev`, a terminal): HTTP
 * listeners whose process runs inside one of `roots`, or is one of `agents` (what the workspace's agents started,
 * by pid with its start time, wherever it runs: they often serve a page from a temp folder). `skip` is our own.
 */
export async function detectServers(
  roots: string[],
  skip: { pids: Set<number>; ports: Set<number> },
  agents: ReadonlyMap<number, string> = new Map(),
  signal?: AbortSignal,
): Promise<DetectedServer[]> {
  const realRoots = await Promise.all(roots.map((r) => realpath(r).catch(() => r)));
  const listening = process.platform === 'win32' ? await windowsListeners(signal) : await unixListeners(skip);
  const open = new Set(listening.map(answerKey));
  for (const [k, a] of answers) if (a === true && !open.has(k)) answers.delete(k);
  const candidates = listening.filter((l) => {
    if (skip.pids.has(l.pid) || skip.ports.has(l.port)) return false;
    const held = l.started !== undefined && agents.get(l.pid) === l.started;
    return (
      (held || (l.cwd && inside(l.cwd, realRoots))) &&
      !isAgentProcess(l.name, l.command) &&
      !isDebugPort(l.command, l.port)
    );
  });
  const http = await Promise.all(candidates.map(isWebServer));
  return candidates.filter((_, i) => http[i]).sort((a, b) => a.port - b.port);
}
