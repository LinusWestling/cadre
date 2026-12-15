#!/usr/bin/env node
// QA run (ARCHITECTURE §7.4): build what is missing or stale, seed the tide-table repo, start the
// built daemon with mock agents and a throwaway data dir, open the seed repos through the API,
// and print the URL. `--desktop` runs the same inside Electron.
//
//   npm run qa:serve   [-- --port 4880] [--out <seed dir>] [--keep] [--no-build] [--speed 1]
//   npm run qa:desktop [-- …same]
//
// Ctrl-C stops the daemon (and every mock agent and dev server it started). The seed dir is left
// in place and printed, so a failed click can be inspected.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_NAME, APP_ENV_PREFIX as PREFIX } from '../packages/shared/src/app.ts';
import { seed } from './qa-seed.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : (argv.find((a) => a.startsWith(`${n}=`))?.slice(n.length + 1) ?? d);
};
const desktop = flag('--desktop');
const port = Number(opt('--port', process.env.QA_PORT ?? '0'));

/* ---------------- build (incremental tsc; vite only when the UI changed) ---------------- */

function newest(dir) {
  let t = 0;
  if (!existsSync(dir)) return t;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = path.join(dir, e.name);
    t = Math.max(t, e.isDirectory() ? newest(p) : statSync(p).mtimeMs);
  }
  return t;
}
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' });

if (!flag('--no-build')) {
  const tsc = path.join(root, 'node_modules/.bin/tsc');
  console.error(`qa: tsc (incremental) shared + daemon${desktop ? ' + desktop' : ''}`);
  run(tsc, ['-p', 'packages/shared/tsconfig.json']);
  run(tsc, ['-p', 'packages/daemon/tsconfig.json']);
  if (desktop) run(tsc, ['-p', 'apps/desktop/tsconfig.json']);
  const uiIndex = path.join(root, 'packages/ui/dist/index.html');
  const uiStale =
    !existsSync(uiIndex) ||
    Math.max(newest(path.join(root, 'packages/ui/src')), newest(path.join(root, 'packages/shared/src'))) >
      statSync(uiIndex).mtimeMs;
  if (uiStale) {
    console.error('qa: vite build (UI changed)');
    try {
      run('npm', ['run', 'build', '-w', 'packages/ui']);
    } catch (e) {
      // A failed vite build can leave a half-written dist that looks up to date next time.
      rmSync(path.join(root, 'packages/ui/dist'), { recursive: true, force: true });
      throw e;
    }
  } else console.error('qa: UI build is up to date');
}

/* ---------------- seed + data dir ---------------- */

const outArg = opt('--out');
let s;
if (outArg && flag('--keep') && existsSync(path.join(outArg, '.qa-seed.json'))) {
  s = JSON.parse(readFileSync(path.join(outArg, '.qa-seed.json'), 'utf8'));
  console.error(`qa: reusing seed in ${s.root}`);
} else {
  s = await seed(outArg);
  console.error(`qa: seeded ${s.root}`);
}
const dataDir = path.join(s.root, '.data');
mkdirSync(dataDir, { recursive: true });
const token = randomBytes(32).toString('base64url');
// The page carries the token itself, as under `npm run dev`: the URL also works without `#token=…`, so the app's
// own Preview tab can show this run. Mock agents and a throwaway data dir only.
const dist = path.join(root, 'packages/ui/dist');
const uiDir = path.join(s.root, '.ui');
rmSync(uiDir, { recursive: true, force: true });
mkdirSync(uiDir);
for (const name of readdirSync(dist))
  if (name !== 'index.html') symlinkSync(path.join(dist, name), path.join(uiDir, name));
writeFileSync(
  path.join(uiDir, 'index.html'),
  readFileSync(path.join(dist, 'index.html'), 'utf8').replace(
    '<head>',
    `<head><meta name="dev-token" content="${token}" />`,
  ),
);
const env = {
  ...process.env,
  [`${PREFIX}_MOCK_AGENTS`]: '1',
  [`${PREFIX}_DATA_DIR`]: dataDir,
  [`${PREFIX}_DESKTOP_TOKEN`]: token,
  ...(desktop ? {} : { [`${PREFIX}_UI_DIR`]: uiDir }),
  [`${PREFIX}_QUIET`]: process.env[`${PREFIX}_QUIET`] ?? '0',
  MOCK_STATE_DIR: path.join(dataDir, 'mock-agents'),
  MOCK_SPEED: opt('--speed', process.env.MOCK_SPEED ?? '1'),
  MOCK_LOG: path.join(s.root, 'gate-violations.log'),
};

/* ---------------- start ---------------- */

let child;
let url;
if (desktop) {
  // Electron picks its own data dir (userData); point it at ours with Chromium's switch and the
  // daemon env. The desktop window gets the token itself, so only the seed repos are opened here.
  const electron = path.join(root, 'node_modules/.bin/electron');
  child = spawn(electron, ['apps/desktop', `--user-data-dir=${path.join(s.root, '.electron')}`], {
    cwd: root,
    env,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  console.error(`qa: Electron started with mock agents. Seed: ${s.repo}`);
  console.error(
    'qa: in the app, open the seed repo (it is also in the recent list once the daemon has opened it).',
  );
} else {
  child = spawn(process.execPath, ['packages/daemon/dist/main.js', `--port=${port}`, '--open-url'], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  url = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('daemon did not print its URL in 20 s')), 20_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      process.stdout.write(d);
      buf += d;
      const m = /UI: (http:\/\/127\.0\.0\.1:\d+)\/#token=/.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    child.once('exit', (code) => reject(new Error(`daemon exited with ${code}`)));
  });
  const open = !flag('--no-open');
  if (open) await openRepos(url, token, [s.merging, ...s.worktrees, s.repo]);
  const full = `${url}/#token=${token}`;
  writeFileSync(path.join(s.root, 'qa-url.txt'), `${full}\n`);
  console.log(`
  ${APP_NAME} QA (mock agents, ${open ? 'seed repo pre-opened' : 'no repos opened: onboarding'})
  URL:   ${full}
  repo:  ${s.repo}  (+ tide-table-merging, 2 worktrees)
  seed:  ${s.root}   (URL also in qa-url.txt)
  data:  ${dataDir}
  Prompts pick a scenario with #scenario:<name> (packages/mock-agent/scenarios/README.md).
`);
}

/** Open the seed repos through the public API (repo.open), most important last = most recent. */
async function openRepos(base, tok, paths) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('could not open /ws'));
  });
  const pending = new Map();
  let id = 0;
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.type === 'welcome') pending.get('hello')?.(msg);
    if (msg.type === 'res') pending.get(msg.id)?.(msg);
  };
  const welcome = new Promise((r) => pending.set('hello', r));
  ws.send(JSON.stringify({ type: 'hello', protocol: 1, token: tok }));
  await welcome;
  for (const p of paths) {
    const rid = ++id;
    const res = new Promise((r) => pending.set(rid, r));
    ws.send(JSON.stringify({ type: 'req', id: rid, method: 'repo.open', params: { path: p } }));
    const r = await res;
    if (!r.ok) console.error(`qa: repo.open ${p} failed: ${r.error?.message}`);
    await new Promise((t) => setTimeout(t, 5)); // distinct lastOpenedAt
  }
  ws.close();
}

const stop = () => {
  child?.kill('SIGTERM');
  setTimeout(() => process.exit(0), 300);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
child.on('exit', (code) => {
  console.error(`qa: ${desktop ? 'Electron' : 'daemon'} exited (${code}). Seed kept in ${s.root}`);
  process.exit(code ?? 0);
});
