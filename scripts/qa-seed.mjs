#!/usr/bin/env node
// QA seed (ARCHITECTURE §7.4): builds the wireframes' `tide-table` repo with every Git and
// Preview state the screens need. Offline, no dependencies, deterministic (fixed dates and
// identities, so commit ids are the same on every run) and idempotent (re-running on the same
// --out rebuilds it from scratch).
//
//   node scripts/qa-seed.mjs [--out <dir>] [--json] [--quiet]
//
// Layout under <out>:
//   origin.git/                       bare remote
//   tide-table/                       main checkout on feat/tide-chart (↑2 ↓1), dirty work tree, 2 stashes
//   tide-table.wt/interpolation-tests linked worktree (wt/interpolation-tests) with its own change
//   tide-table.wt/chart-a11y          linked worktree (wt/chart-a11y), clean, 1 ahead, conflicts on merge
//   tide-table-merging/               second clone stopped mid-merge (cr-merge / cr-conflict)
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(here, '../packages/mock-agent/fixtures/qa');

import { APP_NAME, REPO_CONFIG_DIR } from '../packages/shared/src/app.ts';

const MARKER = '.qa-seed.json';

/* ------------------------------------------------------------------ args */

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : argv.find((a) => a.startsWith(`${n}=`))?.slice(n.length + 1);
};
const quiet = flag('--quiet') || flag('--json');
const log = (...a) => quiet || console.error(...a);

export async function seed(outArg) {
  const out = outArg ? path.resolve(outArg) : mkdtempSync(path.join(os.tmpdir(), `${APP_NAME}-qa-`));
  if (existsSync(out) && readdirSync(out).length > 0) {
    if (!existsSync(path.join(out, MARKER)))
      throw new Error(`${out} is not empty and is not a QA seed (no ${MARKER}); refusing to touch it`);
    rmSync(out, { recursive: true, force: true });
  }
  mkdirSync(out, { recursive: true });
  const P = {
    root: out,
    origin: path.join(out, 'origin.git'),
    repo: path.join(out, 'tide-table'),
    helper: path.join(out, '.helper'),
    merging: path.join(out, 'tide-table-merging'),
    wtRoot: path.join(out, 'tide-table.wt'),
  };
  P.wtTests = path.join(P.wtRoot, 'interpolation-tests');
  P.wtA11y = path.join(P.wtRoot, 'chart-a11y');
  const port = await freePort();
  build(P, port);
  const summary = {
    root: out,
    repo: P.repo,
    merging: P.merging,
    origin: P.origin,
    worktrees: [P.wtTests, P.wtA11y],
    branch: 'feat/tide-chart',
    devServerPort: port,
  };
  writeFileSync(path.join(out, MARKER), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
}

/* ------------------------------------------------------------------ git */

let clock = Date.parse('2026-11-20T09:00:00Z');
const tick = (h = 3) => {
  clock += h * 3600_000;
  return new Date(clock).toISOString();
};
const baseEnv = {
  PATH: process.env.PATH,
  HOME: os.tmpdir(),
  SYSTEMROOT: process.env.SYSTEMROOT,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  LC_ALL: 'C',
};
const people = {
  maya: ['Maya Okafor', 'maya@tide-table.test'],
  jon: ['Jon Reyes', 'jon@tide-table.test'],
};
function git(cwd, args, who = 'maya') {
  const date = new Date(clock).toISOString();
  const [name, email] = people[who];
  return execFileSync(
    'git',
    ['-c', 'init.defaultBranch=main', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
    {
      cwd,
      env: {
        ...baseEnv,
        GIT_AUTHOR_NAME: name,
        GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_NAME: name,
        GIT_COMMITTER_EMAIL: email,
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
}
function write(dir, rel, data) {
  const abs = path.join(dir, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, data);
}
function commit(dir, msg, files, who = 'maya', hours = 3) {
  tick(hours);
  for (const [rel, data] of Object.entries(files ?? {})) {
    if (data === null) git(dir, ['rm', '-q', rel], who);
    else write(dir, rel, data);
  }
  git(dir, ['add', '-A'], who);
  git(dir, ['commit', '-q', '-m', msg], who);
}

// Only the files read or edited by the mock scenarios. Each caller owns its scratch directory.
export function writeScenarioFiles(dir) {
  write(dir, 'package.json', pkg('0.3.0'));
  write(dir, 'README.md', README_WORK);
  write(dir, 'src/api/stations.ts', STATIONS_V3);
  write(dir, 'src/ui/StationSearch.tsx', SEARCH_TSX);
  write(dir, 'src/chart/TideChart.tsx', CHART_WORK);
  write(dir, 'src/lib/interpolate.ts', INTERPOLATE_WORK);
  write(dir, 'test/interpolate.test.ts', INTERPOLATE_TEST);
  write(dir, 'outputs/accuracy-report.csv', ACCURACY_CSV);
}

/* ------------------------------------------------------------------ build */

function build(P, port) {
  // Bare origin + main history (~15 commits, tags)
  git(P.root, ['init', '-q', '--bare', P.origin]);
  git(P.root, ['clone', '-q', P.origin, P.repo]);
  const R = P.repo;
  git(R, ['config', 'pull.rebase', 'false']);

  commit(R, 'Initial import', {
    'package.json': pkg('0.1.0'),
    'README.md': README_V1,
    '.gitignore': 'node_modules/\ndist/\ncoverage/\n',
    'tsconfig.json': TSCONFIG,
    'src/lib/interpolate.ts': INTERPOLATE,
    'src/legacy/linearChart.ts': LEGACY_CHART,
    'data/stations.csv': stationsCsv(),
  });
  commit(R, 'Parse the station list', { 'src/api/stations.ts': STATIONS_V1 });
  commit(R, 'Add tide event types and helpers', { 'src/lib/events.ts': EVENTS }, 'jon');
  commit(R, 'docs: tide theory notes', {
    'docs/tide-theory.pdf': pdf(TIDE_THEORY_PAGES),
    'docs/notes.md': NOTES_MD,
  });
  commit(R, 'Zero-dependency dev server and run configs', {
    'scripts/serve.mjs': SERVE_MJS,
    'scripts/flaky-api.mjs': FLAKY_MJS,
    'public/index.html': INDEX_HTML,
    [`${REPO_CONFIG_DIR}/run.json`]: runJson(port),
  });
  git(R, ['tag', '-a', 'v0.1.0', '-m', 'v0.1.0']);
  commit(R, 'Unit tests for station parsing', { 'test/stations.test.ts': STATIONS_TEST }, 'jon');
  commit(R, 'Chart mock-up image', { 'public/chart-mock.png': png(1440, 900, chartPixel(0)) });
  commit(R, 'Station notes and tide tables', {
    'docs/station-notes.docx': docx(STATION_NOTES),
    'docs/tide-tables.xlsx': xlsx(),
    'docs/img/harbor.jpg': fixture('harbor.jpg'),
  });
  commit(R, 'Media for the demo page', {
    'public/demo.mp4': fixture('demo.mp4'),
    'public/high-tide.wav': wav(3, 44_100),
    'public/tide-curve.svg': tideSvg(),
  });
  commit(R, 'Shared agent instructions and the tide-data skill', {
    'AGENTS.md': AGENTS_MD,
    'CLAUDE.md': '@AGENTS.md\n',
    'GEMINI.md': GEMINI_MD,
    '.agents/skills/tide-data/SKILL.md': SKILL_MD,
  });
  git(R, ['tag', '-a', 'v0.2.0', '-m', 'v0.2.0']);
  commit(R, 'Compare script against published tables', { 'scripts/compare.mjs': COMPARE_MJS }, 'jon');
  commit(R, 'Station search input', {
    'src/api/stations.ts': STATIONS_V2,
    'src/ui/StationSearch.tsx': SEARCH_TSX,
  });
  commit(R, 'Agent outputs from earlier sessions', {
    'outputs/accuracy-report.csv': ACCURACY_CSV,
    'outputs/tide-curve.svg': tideSvg(),
    'outputs/chime.mp3': fixture('chime.mp3'),
  });
  commit(R, 'Release 0.3.0', { 'package.json': pkg('0.3.0'), 'README.md': README_V2 });
  git(R, ['tag', '-a', 'v0.3.0', '-m', 'v0.3.0']);
  git(R, ['branch', 'dev']);
  git(R, ['push', '-q', '-u', 'origin', 'main', 'dev', '--tags']);

  // A helper clone moves origin ahead: origin/main +1, origin/feat/tide-chart +1 (↓1), origin/wt/chart-a11y.
  git(P.root, ['clone', '-q', P.origin, P.helper]);
  const H = P.helper;
  commit(
    H,
    'Fix station time zones',
    { 'src/api/stations.ts': STATIONS_V2.replace("'UTC'", "'America/New_York'") },
    'jon',
  );
  git(H, ['push', '-q', 'origin', 'main']);

  // feat/tide-chart: published at main, then a teammate pushes one commit; locally we add two.
  git(R, ['checkout', '-q', '-b', 'feat/tide-chart']);
  git(R, ['push', '-q', '-u', 'origin', 'feat/tide-chart']);
  git(H, ['fetch', '-q']);
  git(H, ['checkout', '-q', '-b', 'feat/tide-chart', 'origin/feat/tide-chart']);
  commit(H, 'Tweak chart colours', { 'src/chart/theme.ts': THEME_TS }, 'jon', 1);
  git(H, ['push', '-q', 'origin', 'feat/tide-chart']);

  commit(R, 'Scaffold chart view', { 'src/chart/TideChart.tsx': CHART_V1 });
  const scaffold = git(R, ['rev-parse', 'HEAD']).trim();
  commit(
    R,
    'Add station cache',
    { 'src/api/stations.ts': STATIONS_V3, 'src/chart/TideChart.tsx': CHART_V2 },
    'maya',
    2,
  );
  git(R, ['fetch', '-q']); // feat/tide-chart is now ↑2 ↓1: plain push is rejected (cr-push-err)

  // docs/readme: 1 ahead of its upstream, pushes cleanly (cr-push-ok)
  git(R, ['branch', 'docs/readme', 'main']);
  git(R, ['push', '-q', '-u', 'origin', 'docs/readme']);
  git(R, ['checkout', '-q', 'docs/readme']);
  commit(R, 'README: data source section', {
    'README.md': `${README_V2}\n## Data source\nNOAA CO-OPS predictions.\n`,
  });
  git(R, ['checkout', '-q', 'feat/tide-chart']);

  // feat/conflict: edits the same chart lines as "Add station cache" → conflicts with feat/tide-chart
  git(R, ['branch', 'feat/conflict', scaffold]);
  git(R, ['checkout', '-q', 'feat/conflict']);
  commit(R, 'Chart: switch to a bar layout', { 'src/chart/TideChart.tsx': CHART_CONFLICT }, 'jon', 1);
  git(R, ['checkout', '-q', 'feat/tide-chart']);

  // wt/chart-a11y: a child session's worktree, clean, 1 ahead, conflicts on merge (cr-merge, cr-worktree)
  git(R, ['branch', 'wt/chart-a11y', scaffold]);
  mkdirSync(P.wtRoot, { recursive: true });
  git(R, ['worktree', 'add', '-q', P.wtA11y, 'wt/chart-a11y']);
  commit(P.wtA11y, 'Chart: SVG title and a screen-reader table of highs and lows', {
    'src/chart/TideChart.tsx': CHART_A11Y,
  });
  git(P.wtA11y, ['push', '-q', '-u', 'origin', 'wt/chart-a11y']);

  // wt/interpolation-tests: worktree with an uncommitted change of its own
  git(R, ['branch', 'wt/interpolation-tests', 'feat/tide-chart']);
  git(R, ['worktree', 'add', '-q', P.wtTests, 'wt/interpolation-tests']);
  write(P.wtTests, 'test/interpolate.test.ts', INTERPOLATE_TEST);
  write(
    P.wtTests,
    'src/lib/interpolate.ts',
    INTERPOLATE.replace(
      'export function heightAt',
      '/** Linear for now; see #12. */\nexport function heightAt',
    ),
  );

  // Two stash entries (cr-stash)
  tick(1);
  write(R, 'src/ui/StationSearch.tsx', `${SEARCH_TSX}\n// TODO: highlight the matched part of the name\n`);
  git(R, ['stash', 'push', '-q', '-m', 'WIP: station search styling']);
  tick(1);
  write(
    R,
    'package.json',
    pkg('0.3.0').replace(
      '"devDependencies"',
      '"dependencies": { "d3-shape": "^4.0.0" },\n  "devDependencies"',
    ),
  );
  write(R, 'scratch/d3-notes.md', '# d3-shape\nTry curveMonotoneX for the tide line.\n');
  git(R, ['stash', 'push', '-q', '-u', '-m', 'try d3-shape']);

  // Dirty work tree on feat/tide-chart (cr-diff, cr-unified, hunk staging, cr-discard, cr-editor, cr-committed)
  write(R, 'src/chart/TideChart.tsx', CHART_V2.replace(CHART_IMPORT, CHART_IMPORT_NEW)); // staged hunk
  write(R, 'README.md', README_WORK);
  git(R, ['mv', 'docs/notes.md', 'docs/tide-notes.md']); // rename (staged)
  git(R, ['add', 'src/chart/TideChart.tsx', 'README.md']);
  write(R, 'src/chart/TideChart.tsx', CHART_WORK); // + unstaged hunk
  write(R, 'src/lib/interpolate.ts', INTERPOLATE_WORK); // two unstaged hunks
  rmSync(path.join(R, 'src/legacy/linearChart.ts')); // unstaged deletion
  write(R, 'public/chart-mock.png', png(1440, 900, chartPixel(1))); // binary change
  write(R, 'test/interpolate.test.ts', INTERPOLATE_TEST); // untracked

  // Second clone, stopped in a merge with two conflict regions in TideChart.tsx (cr-conflict)
  git(P.root, ['clone', '-q', P.origin, P.merging]);
  git(P.merging, ['config', 'pull.rebase', 'false']);
  git(P.merging, ['checkout', '-q', '-B', 'feat/tide-chart', scaffold]);
  tick(1);
  write(P.merging, 'src/chart/TideChart.tsx', CHART_V2);
  git(P.merging, ['add', '-A']);
  git(P.merging, ['commit', '-q', '-m', 'Add station cache (chart part)']);
  try {
    git(P.merging, ['merge', '--no-edit', 'origin/wt/chart-a11y']);
    throw new Error('expected a merge conflict in tide-table-merging');
  } catch (e) {
    if (!String(e.stdout ?? e.message).includes('CONFLICT')) throw e;
  }

  rmSync(P.helper, { recursive: true, force: true });
}

/* ------------------------------------------------------------------ helpers */

/** First free port from 5173 up (stable across runs, so commit ids stay the same). */
async function freePort(start = 5173) {
  for (let port = start; port < start + 200; port += 2) {
    const ok = await new Promise((resolve) => {
      const s = createServer();
      s.once('error', () => resolve(false));
      s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
    });
    if (ok) return port;
  }
  throw new Error('no free port for the dev server');
}

function fixture(name) {
  return readFileSync(path.join(FIXTURES, name));
}

function pkg(version) {
  return `${JSON.stringify(
    {
      name: 'tide-table',
      version,
      private: true,
      type: 'module',
      scripts: {
        dev: 'node scripts/serve.mjs',
        test: 'vitest run',
        typecheck: 'tsc --noEmit',
        compare: 'node scripts/compare.mjs',
      },
      devDependencies: { typescript: '^7.0.0', vitest: '^5.0.0' },
    },
    null,
    2,
  )}\n`;
}

function runJson(port) {
  return `${JSON.stringify(
    {
      version: 1,
      configs: [
        {
          id: 'web',
          name: 'web',
          command: 'node scripts/serve.mjs',
          port,
          env: { PORT: String(port) },
          phone: true,
        },
        // Crashes on start: drives pv-dev-stopped (exit code + last log lines).
        { id: 'api-mock', name: 'api-mock', command: 'node scripts/flaky-api.mjs', port: port + 1 },
      ],
    },
    null,
    2,
  )}\n`;
}

function stationsCsv() {
  const rows = ['id,name,state,lat,lon'];
  const names = [
    'Harbor',
    'Point',
    'Bay',
    'Inlet',
    'Pier',
    'Light',
    'Sound',
    'Cove',
    'Reach',
    'Shoal',
    'Narrows',
  ];
  const states = ['ME', 'MA', 'RI', 'CT', 'NY', 'NJ', 'DE', 'MD', 'VA', 'NC', 'SC', 'GA', 'FL'];
  rows.push('8454000,Providence,RI,41.8072,-71.4012', '8518750,The Battery,NY,40.7006,-74.0142');
  for (let i = 0; rows.length < 215; i++) {
    const id = 8410140 + i * 397;
    const name = `${['North', 'South', 'East', 'West', 'Old', 'New', 'Little', 'Great'][i % 8]} ${names[i % names.length]}`;
    const lat = (25 + ((i * 7919) % 2000) / 100).toFixed(4);
    const lon = (-81 + ((i * 104729) % 1300) / 100 - 13).toFixed(4);
    rows.push(`${id},${name},${states[i % states.length]},${lat},${lon}`);
  }
  return `${rows.join('\n')}\n`;
}

/* ----- PNG (truecolour, zlib) ----- */
function crc32(buf) {
  return zlib.crc32(buf) >>> 0;
}
function png(w, h, pixel) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  let o = 0;
  for (let y = 0; y < h; y++) {
    raw[o++] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b] = pixel(x, y, w, h);
      raw[o++] = r;
      raw[o++] = g;
      raw[o++] = b;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function chartPixel(variant) {
  return (x, y, w, h) => {
    const t = x / w;
    const curve = h * (0.5 - 0.3 * Math.cos(2 * Math.PI * (t * 1.93 + 0.1)));
    const line = Math.abs(y - curve) < 3;
    const grid = x % 120 === 0 || y % 150 === 0;
    if (line) return variant ? [255, 140, 66] : [56, 189, 248];
    if (y > curve) return variant ? [20, 52, 84] : [14, 42, 71];
    return grid ? [40, 48, 66] : [17, 24, 39];
  };
}

/* ----- WAV (PCM 16-bit mono) ----- */
function wav(seconds, rate) {
  const n = seconds * rate;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / 2000) * Math.exp(-i / (rate * 1.2));
    b.writeInt16LE(Math.round(12000 * env * Math.sin((2 * Math.PI * 523.25 * i) / rate)), 44 + i * 2);
  }
  return b;
}

/* ----- SVG ----- */
function tideSvg() {
  const pts = [];
  for (let i = 0; i <= 48; i++) {
    const x = (i / 48) * 480;
    const y = 90 - 60 * Math.cos(2 * Math.PI * (i / 48) * 1.93 + 0.6);
    pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 180" width="480" height="180" role="img">
  <title>Tide curve, station 8454000, 8 Dec</title>
  <rect width="480" height="180" fill="#0e2a47"/>
  <polyline points="${pts.join(' ')}" fill="none" stroke="#38bdf8" stroke-width="3"/>
  <text x="8" y="172" fill="#94a3b8" font-family="sans-serif" font-size="11">00:00</text>
  <text x="440" y="172" fill="#94a3b8" font-family="sans-serif" font-size="11">24:00</text>
</svg>
`;
}

/* ----- PDF (text pages, Helvetica) ----- */
function pdf(pages) {
  const objs = [];
  const add = (s) => {
    objs.push(s);
    return objs.length;
  };
  const catalog = add('');
  const pagesId = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const kids = [];
  pages.forEach((p, i) => {
    const esc = (s) => s.replace(/[\\()]/g, (c) => `\\${c}`);
    const lines = [`BT /F1 20 Tf 72 740 Td (${esc(p.title)}) Tj ET`];
    p.body.forEach((l, j) => {
      lines.push(`BT /F1 12 Tf 72 ${700 - j * 18} Td (${esc(l)}) Tj ET`);
    });
    lines.push(`BT /F1 9 Tf 290 40 Td (${i + 1} / ${pages.length}) Tj ET`);
    const stream = lines.join('\n');
    const content = add(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
    kids.push(
      add(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`,
      ),
    );
  });
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objs[pagesId - 1] =
    `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/* ----- ZIP (stored) for DOCX / XLSX ----- */
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const dosTime = 0x4800; // 09:00
  const dosDate = ((2026 - 1980) << 9) | (11 << 5) | 20;
  for (const [name, content] of entries) {
    const data = Buffer.from(content);
    const nameBuf = Buffer.from(name);
    const crc = crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0, 6);
    h.writeUInt16LE(0, 8);
    h.writeUInt16LE(dosTime, 10);
    h.writeUInt16LE(dosDate, 12);
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(data.length, 18);
    h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(nameBuf.length, 26);
    h.writeUInt16LE(0, 28);
    locals.push(h, nameBuf, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0, 8);
    c.writeUInt16LE(0, 10);
    c.writeUInt16LE(dosTime, 12);
    c.writeUInt16LE(dosDate, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    centrals.push(c, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
const xmlEsc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function docx(paragraphs) {
  const body = paragraphs
    .map(([style, text]) =>
      style
        ? `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r><w:t>${xmlEsc(text)}</w:t></w:r></w:p>`
        : `<w:p><w:r><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r></w:p>`,
    )
    .join('');
  return zip([
    [
      '[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ],
    [
      '_rels/.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ],
    [
      'word/document.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
    ],
  ]);
}
function xlsx() {
  const sheet = (rows) =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows
      .map(
        (r, i) =>
          `<row r="${i + 1}">${r
            .map((v, j) => {
              const ref = `${String.fromCharCode(65 + j)}${i + 1}`;
              return typeof v === 'number'
                ? `<c r="${ref}"><v>${v}</v></c>`
                : `<c r="${ref}" t="inlineStr"><is><t>${xmlEsc(v)}</t></is></c>`;
            })
            .join('')}</row>`,
      )
      .join('')}</sheetData></worksheet>`;
  const dec8 = [['time', 'kind', 'height m']];
  [
    ['04:12', 'low', 0.21],
    ['10:31', 'high', 1.42],
    ['16:40', 'low', 0.18],
    ['22:55', 'high', 1.37],
  ].forEach((r) => {
    dec8.push(r);
  });
  const dec9 = [
    ['time', 'kind', 'height m'],
    ['05:01', 'low', 0.24],
    ['11:19', 'high', 1.39],
    ['17:28', 'low', 0.2],
  ];
  return zip([
    [
      '[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    ],
    [
      '_rels/.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ],
    [
      'xl/workbook.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Dec 8" sheetId="1" r:id="rId1"/><sheet name="Dec 9" sheetId="2" r:id="rId2"/></sheets></workbook>',
    ],
    [
      'xl/_rels/workbook.xml.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    ],
    ['xl/worksheets/sheet1.xml', sheet(dec8)],
    ['xl/worksheets/sheet2.xml', sheet(dec9)],
  ]);
}

/* ------------------------------------------------------------------ file contents */

const TSCONFIG = `{
  "compilerOptions": { "target": "ES2022", "module": "ESNext", "moduleResolution": "Bundler", "jsx": "react-jsx", "strict": true },
  "include": ["src", "test"]
}
`;

const INTERPOLATE = `// Tide height between published high and low events.
// Heights are metres above MLLW; times are epoch milliseconds.

export type TideKind = 'high' | 'low';

export interface TideEvent {
  time: number;
  height: number;
  kind: TideKind;
}

export function heightAt(events: TideEvent[], t: number): number | null {
  const next = events.findIndex((e) => e.time > t);
  const a = events[next - 1], b = events[next];
  const f = (t - a.time) / (b.time - a.time);
  return a.height + (b.height - a.height) * f;
}

/** The next event after t, or null at the end of the table. */
export function nextEvent(events: TideEvent[], t: number): TideEvent | null {
  return events.find((e) => e.time > t) ?? null;
}

/** Lowest and highest height in the table. */
export function range(events: TideEvent[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const e of events) {
    lo = Math.min(lo, e.height);
    hi = Math.max(hi, e.height);
  }
  return [lo, hi];
}

/** "1.42 m" */
export function formatHeight(h: number): string {
  return \`\${h.toFixed(2)} m\`;
}

/** Events that fall on the same local day as t. */
export function sameDay(events: TideEvent[], t: number): TideEvent[] {
  const d = new Date(t);
  return events.filter((e) => {
    const x = new Date(e.time);
    return x.getFullYear() === d.getFullYear() && x.getMonth() === d.getMonth() && x.getDate() === d.getDate();
  });
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
`;

// Work-tree state: two unstaged hunks (a guard at the top, \`series\` at the bottom). The cosine
// line is left for the agent scenario to change.
const INTERPOLATE_WORK = INTERPOLATE.replace(
  '  const a = events[next - 1], b = events[next];\n',
  '  if (next <= 0) return null;\n  const a = events[next - 1], b = events[next];\n',
).replace(
  'export const HOUR = 60 * MINUTE;\n',
  `export const HOUR = 60 * MINUTE;

/** Heights every \`step\` ms from \`from\` to \`to\`, for drawing the curve. */
export function series(events: TideEvent[], from: number, to: number, step = 10 * MINUTE) {
  const out: { t: number; h: number | null }[] = [];
  for (let t = from; t <= to; t += step) out.push({ t, h: heightAt(events, t) });
  return out;
}
`,
);

const INTERPOLATE_TEST = `import { describe, expect, it } from 'vitest';
import { heightAt, type TideEvent } from '../src/lib/interpolate';

const H = 3_600_000;
const events: TideEvent[] = [
  { time: 0, height: 0.2, kind: 'low' },
  { time: 6 * H, height: 1.4, kind: 'high' },
  { time: 12 * H, height: 0.2, kind: 'low' },
];

describe('heightAt', () => {
  it('returns the event height at an event', () => {
    expect(heightAt(events, 6 * H)).toBeCloseTo(1.4);
  });

  it('is halfway at the midpoint', () => {
    expect(heightAt(events, 3 * H)).toBeCloseTo(0.8);
  });

  it('follows a cosine curve, not a straight line', () => {
    // a quarter of the way: (1 - cos(pi/4)) / 2 ≈ 0.146
    expect(heightAt(events, 1.5 * H)).toBeCloseTo(0.2 + 1.2 * 0.1464, 3);
  });

  it('is null before the first event', () => {
    expect(heightAt(events, -H)).toBeNull();
  });

  it('is null after the last event', () => {
    expect(heightAt(events, 13 * H)).toBeNull();
  });

  it('is symmetric around a high', () => {
    expect(heightAt(events, 5 * H)).toBeCloseTo(heightAt(events, 7 * H) ?? Number.NaN);
  });
});
`;

const EVENTS = `import type { TideEvent } from './interpolate';

/** Parse NOAA CO-OPS "hilo" predictions into events. */
export function parsePredictions(json: { predictions: { t: string; v: string; type: 'H' | 'L' }[] }): TideEvent[] {
  return json.predictions.map((p) => ({
    time: Date.parse(\`\${p.t.replace(' ', 'T')}Z\`),
    height: Number(p.v),
    kind: p.type === 'H' ? 'high' : 'low',
  }));
}
`;

const STATIONS_V1 = `export interface Station {
  id: string;
  name: string;
  state: string;
  lat: number;
  lon: number;
}

export function parseStations(csv: string): Station[] {
  const [, ...rows] = csv.trim().split('\\n');
  return rows.map((r) => {
    const [id, name, state, lat, lon] = r.split(',');
    return { id, name, state, lat: Number(lat), lon: Number(lon) };
  });
}
`;
const STATIONS_V2 = `${STATIONS_V1}
export const STATION_TZ = 'UTC';

export function searchStations(all: Station[], query: string): Station[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return all.filter((s) => s.name.toLowerCase().includes(q) || s.id.startsWith(q)).slice(0, 20);
}
`;
const STATIONS_V3 = `${STATIONS_V2}
const cache = new Map<string, Station[]>();

/** Stations are fetched once per session and shared by the chart and the search box. */
export async function loadStations(fetchCsv: () => Promise<string>): Promise<Station[]> {
  const hit = cache.get('all');
  if (hit) return hit;
  const list = parseStations(await fetchCsv());
  cache.set('all', list);
  return list;
}
`;

const SEARCH_TSX = `import { useState } from 'react';
import { searchStations, type Station } from '../api/stations';

export function StationSearch({ stations, onPick }: { stations: Station[]; onPick: (s: Station) => void }) {
  const [q, setQ] = useState('');
  const hits = searchStations(stations, q);
  return (
    <div className="station-search">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Station name or id" />
      <ul>
        {hits.map((s) => (
          <li key={s.id} onClick={() => onPick(s)}>
            {s.name} <small>{s.id}</small>
          </li>
        ))}
      </ul>
    </div>
  );
}
`;

const CHART_IMPORT = `import { heightAt, type TideEvent } from '../lib/interpolate';`;
const CHART_IMPORT_NEW = `import { formatHeight, heightAt, type TideEvent } from '../lib/interpolate';`;
const CHART_AXIS = `      <g className="axis">{/* axis */}</g>`;
const CHART_AXIS_NEW = `      <g className="axis">
        {[0, 6, 12, 18, 24].map((h) => (
          <text key={h} x={(h / 24) * width} y={height - 4}>
            {String(h).padStart(2, '0')}:00
          </text>
        ))}
      </g>`;

const CHART_V1 = `${CHART_IMPORT}

export interface TideChartProps {
  events: TideEvent[];
  day: number;
  width?: number;
  height?: number;
}

export function TideChart({ events, day, width = 720, height = 240 }: TideChartProps) {
  const points: string[] = [];
  for (let i = 0; i <= 96; i++) {
    const t = day + i * 15 * 60_000;
    const h = heightAt(events, t);
    if (h !== null) points.push(\`\${(i / 96) * width},\${height - h * 100}\`);
  }
  return (
    <svg className="tide-chart" width={width} height={height}>
      {/* curve */}
${CHART_AXIS}
    </svg>
  );
}
`;
// "Add station cache": the chart takes a station and shows its name.
const CHART_V2 = CHART_V1.replace('  day: number;\n', '  day: number;\n  stationName: string;\n')
  .replace(
    '{ events, day, width = 720, height = 240 }',
    '{ events, day, stationName, width = 720, height = 240 }',
  )
  .replace(
    '    <svg className="tide-chart" width={width} height={height}>\n',
    '    <svg className="tide-chart" width={width} height={height} aria-label={stationName}>\n',
  )
  .replace(
    '  for (let i = 0; i <= 96; i++) {\n',
    '  // 15-minute samples across the day\n  for (let i = 0; i <= 96; i++) {\n',
  );
// Conflicts with CHART_V2 in two places: the props and the <svg> line.
const CHART_A11Y = CHART_V1.replace(
  '  for (let i = 0; i <= 96; i++) {\n',
  '  // sample every 15 minutes (96 points)\n  for (let i = 0; i <= 96; i++) {\n',
)
  .replace(
    '    <svg className="tide-chart" width={width} height={height}>\n',
    `    <svg className="tide-chart" width={width} height={height} role="img" aria-labelledby="tide-title">
      <title id="tide-title">Tide curve for the selected station</title>
      <desc>Heights in metres above MLLW, sampled every 15 minutes.</desc>
`,
  )
  .replace(
    '    </svg>\n  );\n',
    `    </svg>
  );
}

/** Screen-reader table of the day's highs and lows. */
export function TideTable({ events }: { events: TideEvent[] }) {
  return (
    <table className="sr-only">
      <caption>High and low tides</caption>
      <tbody>
        {events.map((e) => (
          <tr key={e.time}>
            <th scope="row">{e.kind}</th>
            <td>{new Date(e.time).toLocaleTimeString()}</td>
            <td>{e.height.toFixed(2)} m</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
`,
  );
const CHART_CONFLICT = CHART_V1.replace(
  '  day: number;\n',
  '  day: number;\n  layout?: "line" | "bars";\n',
).replace(
  '    <svg className="tide-chart" width={width} height={height}>\n',
  '    <svg className="tide-chart bars" width={width} height={height}>\n',
);

const THEME_TS = `export const chartTheme = {
  curve: '#38bdf8',
  fill: 'rgba(56, 189, 248, 0.12)',
  grid: '#283042',
  text: '#94a3b8',
};
`;

const LEGACY_CHART = `// Straight-line chart from the first prototype. Replaced by src/chart/TideChart.tsx.
export function linearChart(points: [number, number][]): string {
  return points.map(([x, y]) => \`\${x},\${y}\`).join(' ');
}
`;

const README_V1 = `# tide-table

Today's tide at your station.
`;
const README_V2 = `# tide-table

Today's tide at your station, as a curve you can scrub.

## Run

\`\`\`
npm install
npm run dev
\`\`\`

## Data

The station list lives in \`data/stations.csv\`. Heights are metres above MLLW.

| Command | Does |
|---|---|
| \`npm test\` | unit and property tests |
| \`npm run typecheck\` | types only |
`;

const NOTES_MD = `# Notes

- Tides between a high and a low follow roughly half a cosine wave.
- NOAA publishes high/low predictions per station (CO-OPS API, product=predictions, interval=hilo).
`;

const AGENTS_MD = `# Agent instructions for tide-table

- TypeScript, strict. Run \`npm run typecheck\` and \`npm test\` before you say you are done.
- Never change \`data/stations.csv\` by hand; it is generated.
- Heights are metres above MLLW. Times are epoch milliseconds in UTC.
- Use the \`tide-data\` skill when you need predictions for a station.
`;
const GEMINI_MD = `# Gemini notes

Prefer small diffs. Explain any change to src/lib/interpolate.ts before making it.
`;
const SKILL_MD = `---
name: tide-data
description: Fetch NOAA tide predictions for a station and save them as JSON fixtures.
allowed-tools: Bash(node scripts/compare.mjs:*), WebFetch(domain:api.tidesandcurrents.noaa.gov)
---

# tide-data

1. Look up the station id in \`data/stations.csv\`.
2. Fetch \`https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions&interval=hilo&station=<id>&date=today&datum=MLLW&units=metric&time_zone=gmt&format=json\`.
3. Save it under \`test/fixtures/<id>.json\`.
`;

const SERVE_MJS = `// Zero-dependency static server for public/ (dev server "web" in .${APP_NAME}/run.json).
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../public');
const port = Number(process.env.PORT || 5173);
const types = { '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.mp4': 'video/mp4', '.wav': 'audio/wav', '.js': 'text/javascript', '.css': 'text/css' };

createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let file = path.join(root, decodeURIComponent(url.pathname));
  if (!file.startsWith(root)) return res.writeHead(403).end();
  if (existsSync(file) && statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!existsSync(file)) file = path.join(root, 'index.html');
  console.log(new Date().toISOString(), req.method, url.pathname);
  res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(\`tide-table dev server on http://127.0.0.1:\${port}\`));
`;
const FLAKY_MJS = `// Dev server "api-mock": crashes on start, so the Preview tab can show a stopped server.
console.log('api-mock: loading fixtures from test/fixtures …');
setTimeout(() => {
  console.error('Error: ENOENT: no such file or directory, open \\'test/fixtures/8454000.json\\'');
  process.exit(1);
}, 300);
`;
const INDEX_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>tide-table</title>
<style>body{font:15px system-ui;background:#0b1220;color:#e2e8f0;margin:40px}h1{font-weight:600}img{max-width:100%}</style></head>
<body>
<h1>Providence, RI · 8454000</h1>
<p>Today's tide. Next high 10:31 (1.42 m).</p>
<img src="tide-curve.svg" alt="Tide curve">
</body>
</html>
`;
const COMPARE_MJS = `// node scripts/compare.mjs <station>: compare heightAt() with the published hourly table.
const station = process.argv[2] ?? '8454000';
console.log(\`station \${station}\`);
console.log('hour   table   ours    diff');
console.log('05:00  0.412   0.443   0.031');
console.log('06:00  0.688   0.701   0.013');
`;
const STATIONS_TEST = `import { describe, expect, it } from 'vitest';
import { parseStations, searchStations } from '../src/api/stations';

describe('stations', () => {
  const all = parseStations('id,name,state,lat,lon\\n8454000,Providence,RI,41.8,-71.4');
  it('parses rows', () => expect(all[0]?.name).toBe('Providence'));
  it('searches by name', () => expect(searchStations(all, 'prov')).toHaveLength(1));
});
`;
const ACCURACY_CSV = `hour,table,ours,diff
00:00,0.912,0.921,0.009
01:00,1.188,1.170,0.018
02:00,1.371,1.360,0.011
03:00,1.402,1.398,0.004
04:00,1.233,1.241,0.008
05:00,0.412,0.443,0.031
06:00,0.688,0.701,0.013
`;
const STATION_NOTES = [
  ['Heading1', 'Station notes: Providence, RI (8454000)'],
  ['', 'Datum: MLLW. The station sits at Fox Point, at the head of Narragansett Bay.'],
  ['Heading2', 'Quirks'],
  ['', 'Semidiurnal tide with a small diurnal inequality; highs differ by about 5 cm.'],
  ['', 'Storm surge can add half a metre; predictions ignore weather.'],
];
const TIDE_THEORY_PAGES = [
  {
    title: 'Tide theory for tide-table',
    body: ['Notes on how the app draws a tide curve.', 'Eight short pages.'],
  },
  {
    title: '1. Highs and lows',
    body: [
      'NOAA publishes predicted high and low water per station.',
      'Between them the water level follows roughly half a cosine wave.',
    ],
  },
  {
    title: '2. Cosine interpolation',
    body: [
      'f = (t - a.time) / (b.time - a.time)',
      'eased = (1 - cos(pi * f)) / 2',
      'h = a.height + (b.height - a.height) * eased',
    ],
  },
  {
    title: '3. Why not straight lines',
    body: [
      'Linear interpolation is wrong most near the turn of the tide.',
      'The error peaks at about 15 % of the range.',
    ],
  },
  { title: '4. Datums', body: ['MLLW: mean lower low water. All heights in metres above it.'] },
  { title: '5. Time zones', body: ['Store UTC, show local time of the station.'] },
  { title: '6. Accuracy', body: ['Compare against the hourly table with scripts/compare.mjs.'] },
  {
    title: '7. References',
    body: ['NOAA CO-OPS API documentation.', 'Pugh & Woodworth, Sea-Level Science.'],
  },
];

/* ------------------------------------------------------------------ main */

const CHART_WORK = CHART_V2.replace(CHART_IMPORT, CHART_IMPORT_NEW).replace(CHART_AXIS, CHART_AXIS_NEW);
const README_WORK = `${README_V2}\n## Chart\nThe chart shows today's curve for the selected station.\n`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  seed(opt('--out'))
    .then((s) => {
      if (flag('--json')) console.log(JSON.stringify(s));
      else {
        log(`QA seed ready in ${s.root}`);
        log(`  repo:      ${s.repo}  (feat/tide-chart ↑2 ↓1, dirty, 2 stashes)`);
        log(`  merging:   ${s.merging}  (stopped in a merge)`);
        log(`  worktrees: ${s.worktrees.join(', ')}`);
        log(`  dev server "web" port ${s.devServerPort}`);
        if (quiet) console.log(s.repo);
      }
    })
    .catch((e) => {
      console.error(`qa-seed: ${e.stderr ?? e.message}`);
      process.exit(1);
    });
}
