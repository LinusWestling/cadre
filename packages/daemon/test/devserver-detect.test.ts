import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  detectServers,
  inside,
  isAgentProcess,
  isDebugPort,
  parseAddress,
  parseLsofListen,
  unescapeLsof,
} from '../src/modules/devserver/detect.ts';
import {
  parseWindowsListeners,
  powershell,
  snapshot,
  stopWindowsListener,
} from '../src/modules/devserver/windows.ts';
import { eventually } from './support/eventually.ts';
import { tempDir } from './support/tmp.ts';

describe('dev servers started outside the app', () => {
  it('reads lsof listeners: one per pid and port, IPv4 loopback preferred', () => {
    const out = [
      'p10',
      'cnode',
      'f20',
      'n[::1]:5173',
      'f21',
      'n127.0.0.1:5173',
      'p11',
      'cpostgres',
      'f3',
      'n*:5432',
    ].join('\n');
    expect(parseLsofListen(out)).toEqual([
      { pid: 10, name: 'node', port: 5173, host: '127.0.0.1' },
      { pid: 11, name: 'postgres', port: 5432, host: '127.0.0.1' },
    ]);
    expect(parseAddress('[::]:3000')).toEqual({ host: '::1', port: 3000 });
    expect(parseAddress('192.168.1.4:8080')).toEqual({ host: '192.168.1.4', port: 8080 });
    expect(parseAddress('garbage')).toBeNull();
  });

  it('never takes a coding agent for a dev server', () => {
    expect(isAgentProcess('claude', '/x/claude.app/Contents/MacOS/claude --output-format stream-json')).toBe(
      true,
    );
    expect(isAgentProcess('node', 'node /usr/local/bin/gemini --acp')).toBe(true);
    expect(isAgentProcess('codex', 'codex app-server')).toBe(true);
    expect(isAgentProcess('mcode', '/home/user/.minimax-code/bin/mcode acp')).toBe(true);
    expect(isAgentProcess('node', 'node /repo/node_modules/.bin/vite')).toBe(false);
  });

  it('matches folders, not name prefixes', () => {
    expect(inside('/a/repo/web', ['/a/repo'])).toBe(true);
    expect(inside('/a/repo', ['/a/repo'])).toBe(true);
    expect(inside('/a/repo-other', ['/a/repo'])).toBe(false);
    expect(inside('/a/ma\u030al/web', ['/a/m\u00e5l'])).toBe(process.platform === 'darwin');
  });

  it('never takes a browser’s debugger for a dev server, also on a port it picked itself', () => {
    expect(isDebugPort('/x/Chromium --remote-debugging-port=0 --headless', 51234)).toBe(true);
    expect(isDebugPort('node server.js', 51234)).toBe(false);
  });

  it('reads paths lsof escaped', () => {
    expect(unescapeLsof('/a/m\\xc3\\xa5lning/x')).toBe('/a/målning/x');
    expect(unescapeLsof('/a/plain')).toBe('/a/plain');
    expect(unescapeLsof('/a/raw\\\\x61')).toBe('/a/raw\\x61');
  });

  const kids: ChildProcess[] = [];
  afterEach(() => {
    for (const k of kids.splice(0)) k.kill();
  });

  const serve = (cwd: string, http: boolean, delayMs = 0) =>
    new Promise<number>((resolve, reject) => {
      const code = http
        ? `const s=require('http').createServer((q,r)=>setTimeout(()=>r.end('hi'),${delayMs}));s.listen(0,'127.0.0.1',()=>console.log(s.address().port))`
        : "const s=require('net').createServer(c=>c.destroy());s.listen(0,'127.0.0.1',()=>console.log(s.address().port))";
      const k = spawn(process.execPath, ['-e', code], { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
      kids.push(k);
      k.stdout?.once('data', (d: Buffer) => resolve(Number(String(d).trim())));
      k.once('error', reject);
    });

  it('finds an HTTP server running inside the repo, and only that', async () => {
    const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'det-repo-')));
    const other = realpathSync(mkdtempSync(path.join(tmpdir(), 'det-other-')));
    const [mine, raw, elsewhere] = await Promise.all([
      serve(repo, true),
      serve(repo, false),
      serve(other, true),
    ]);
    if (process.platform === 'win32') {
      const diagnostic = `
if ($env:TEST_LISTENER_PID) {
  $fixture = [int]$env:TEST_LISTENER_PID
  $socket = $sockets | Where-Object OwningProcess -eq $fixture | Select-Object -First 1
  $diag = [pscustomobject]@{process=$birth.ContainsKey($fixture); metadata=$processes.ContainsKey($fixture);
    socket=[bool]$socket; loopback=($socket.LocalAddress -eq '127.0.0.1');
    dir=([ListenerDirectory]::Cwd($fixture) -eq $env:TEST_LISTENER_DIR);
    emitted=[bool]($rows | Where-Object pid -eq $fixture)}
  [Console]::Error.WriteLine(($diag | ConvertTo-Json -Compress))
}
`;
      const output = execFileSync(
        powershell,
        ['-NoProfile', '-NonInteractive', '-Command', snapshot + diagnostic],
        {
          env: {
            ...process.env,
            TEST_LISTENER_PID: String(kids[0]?.pid),
            TEST_LISTENER_DIR: repo + path.sep,
          },
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'inherit'],
          timeout: 10000,
        },
      );
      const fixture = parseWindowsListeners(output).find((l) => l.pid === kids[0]?.pid);
      expect(fixture?.cwd).toBe(repo);
      expect(fixture?.port).toBe(mine);
    }
    const found = await detectServers([repo], { pids: new Set([process.pid]), ports: new Set() });
    const ports = found.map((f) => f.port);
    expect(ports).toContain(mine);
    expect(ports).not.toContain(raw); // not HTTP
    expect(ports).not.toContain(elsewhere); // another folder
    const f = found.find((x) => x.port === mine);
    expect(f?.cwd).toBe(repo);
    expect(f?.command).toContain('-e');
    const skipped = await detectServers([repo], { pids: new Set(), ports: new Set([mine]) });
    expect(skipped.map((x) => x.port)).not.toContain(mine);
    if (process.platform === 'win32') {
      if (!f?.started || f.pid !== kids[0]?.pid) throw new Error('Expected the fixture process');
      await expect(stopWindowsListener(f.pid, '1')).rejects.toThrow();
      expect(kids[0]?.exitCode).toBeNull();
      await stopWindowsListener(f.pid, f.started);
      await eventually(() => kids[0]?.exitCode !== null, { what: 'the approved listener to exit' });
    }
  }, 40_000);

  describe('servers that used to be missed', () => {
    const none = { pids: new Set<number>(), ports: new Set<number>() };
    const portsIn = async (root: string, agents?: Map<number, string>) =>
      (await detectServers([root], none, agents)).map((f) => f.port);

    it('finds servers three levels above and below, but not a sibling or fourth ancestor', async () => {
      const top = realpathSync(await tempDir('det-'));
      const project = path.join(top, 'project');
      const nested = path.join(project, 'App', 'Packages', 'UI');
      mkdirSync(path.join(nested, 'Sources'), { recursive: true });
      mkdirSync(path.join(project, 'Other'));
      const port = await serve(project, true);
      const child = await serve(nested, true);
      const sibling = await serve(path.join(project, 'Other'), true);
      const fromChild = await portsIn(nested);
      expect(fromChild).toContain(port);
      expect(fromChild).not.toContain(sibling);
      expect(await portsIn(project)).toContain(child);
      expect(await portsIn(path.join(nested, 'Sources'))).not.toContain(port);
    }, 40_000);

    it('a folder with letters outside ASCII', async () => {
      const dir = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), 'det-'))), 'målning');
      mkdirSync(dir);
      const port = await serve(dir, true);
      expect(await portsIn(dir)).toContain(port);
    }, 40_000);

    it.skipIf(process.platform === 'win32')(
      'a server an agent started outside the folder',
      async () => {
        const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'det-repo-')));
        const other = realpathSync(mkdtempSync(path.join(tmpdir(), 'det-other-')));
        const port = await serve(other, true);
        expect(await portsIn(repo)).not.toContain(port);
        const pid = kids.at(-1)?.pid ?? 0;
        const started = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
          env: { ...process.env, LC_ALL: 'C' },
          encoding: 'utf8',
        });
        const at = started.trim().replace(/\s+/g, ' ');
        expect(await portsIn(repo, new Map([[pid, at]]))).toContain(port);
        // Another process that was given the id of one the agent held.
        expect(await portsIn(repo, new Map([[pid, 'Mon Jan 1 00:00:00 2024']]))).not.toContain(port);
      },
      40_000,
    );

    it('a server whose first answer takes longer than a scan', async () => {
      const repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'det-repo-')));
      const port = await serve(repo, true, 2_500);
      expect(await portsIn(repo)).not.toContain(port);
      await eventually(async () => (await portsIn(repo)).includes(port), {
        timeoutMs: 10_000,
        what: 'the slow server to be listed',
      });
    }, 40_000);
  });
});
