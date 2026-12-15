import { execFile } from 'node:child_process';
import { readlink, realpath } from 'node:fs/promises';
import { request } from 'node:http';
import path from 'node:path';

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
  /** Full command line, for the label. */
  command: string;
  /** The process's working directory (inside one of the roots). */
  cwd: string;
}

/**
 * A non-zero exit still yields its output (lsof exits 1 when nothing listens). A tool that cannot
 * run at all (missing, EPERM in a sandbox) rejects, so the caller can say detection is degraded.
 */
const run = (cmd: string, args: string[]) =>
  new Promise<string>((resolve, reject) => {
    execFile(cmd, args, { timeout: 4000, maxBuffer: 4 << 20 }, (e, out) => {
      if (e && typeof e.code === 'string' && !out) reject(e);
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
  if (process.platform === 'win32') return [];
  return parseLsofListen(await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn']));
}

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
    else if (line[0] === 'n' && pid) out.set(pid, line.slice(1));
  }
  return out;
}

async function commands(pids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!pids.length) return out;
  for (const line of (await run('ps', ['-o', 'pid=,args=', '-p', pids.join(',')])).split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) out.set(Number(m[1]), m[2] ?? '');
  }
  return out;
}

/**
 * The coding agents themselves listen on loopback (Claude's IDE bridge answers HTTP), and they run
 * in the repo: never a dev server.
 */
const AGENT = /^(claude|codex|gemini|kimi|mcode|qwen|opencode|cursor-agent)(\.(js|mjs|exe))?$/i;
export function isAgentProcess(name: string, command: string): boolean {
  if (AGENT.test(name)) return true;
  const [first = '', second = ''] = command.split(/\s+/);
  const base = (s: string) => path.basename(s);
  if (AGENT.test(base(first))) return true;
  return /^node(js)?$|^bun$|^deno$/.test(base(first)) && AGENT.test(base(second));
}

/**
 * Is `port` this process's debugger port? A browser's or Node's answers HTTP, but there is no page on it to
 * preview. Only that port: the same process may serve pages on another.
 */
export function isDebugPort(command: string, port: number): boolean {
  const words = command.split(/\s+/);
  const value = (flag: string): string | undefined => {
    const i = words.findIndex((w) => w === flag || w.startsWith(`${flag}=`));
    return i < 0 ? undefined : words[i] === flag ? words[i + 1] : words[i]?.slice(flag.length + 1);
  };
  /** `9300`, `127.0.0.1:9300`, `[::1]:9300` */
  const portOf = (v: string | undefined) => Number(/(?:^|:)(\d+)$/.exec(v ?? '')?.[1] ?? Number.NaN);
  if (portOf(value('--remote-debugging-port')) === port) return true;
  const inspect = words.find((w) => /^--inspect(-brk|-wait)?(=|$)/.test(w));
  if (!inspect) return false;
  const own = portOf(inspect.split('=')[1]);
  const set = portOf(value('--inspect-port') ?? value('--debug-port'));
  return port === (Number.isNaN(own) ? (Number.isNaN(set) ? 9229 : set) : own);
}

export function inside(dir: string, roots: string[]): boolean {
  return roots.some((r) => dir === r || dir.startsWith(r.endsWith(path.sep) ? r : r + path.sep));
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
    req.end();
  });
}

/**
 * Web servers started outside the Dev server tab (an agent's `npm run dev`, a terminal): HTTP
 * listeners whose process runs inside one of `roots`. `skipPids` and `skipPorts` are our own.
 */
export async function detectServers(
  roots: string[],
  skip: { pids: Set<number>; ports: Set<number> },
): Promise<DetectedServer[]> {
  const realRoots = await Promise.all(roots.map((r) => realpath(r).catch(() => r)));
  const all = (await listeners()).filter((l) => !skip.pids.has(l.pid) && !skip.ports.has(l.port));
  const pids = [...new Set(all.map((l) => l.pid))];
  const [dirs, cmds] = await Promise.all([cwds(pids), commands(pids)]);
  const candidates = all.filter((l) => {
    const d = dirs.get(l.pid);
    const cmd = cmds.get(l.pid) ?? '';
    return d && inside(d, realRoots) && !isAgentProcess(l.name, cmd) && !isDebugPort(cmd, l.port);
  });
  const http = await Promise.all(candidates.map((l) => answersHttp(l.host, l.port)));
  return candidates
    .filter((_, i) => http[i])
    .map((l) => ({ ...l, command: cmds.get(l.pid) ?? l.name, cwd: dirs.get(l.pid) ?? '' }))
    .sort((a, b) => a.port - b.port);
}
