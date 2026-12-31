// Import-boundary checker (AGENTS.md "Dependency direction").
//   node scripts/check-boundaries.mjs [repoRoot]
// Fails on any violation missing from scripts/boundaries-allowlist.json and on allowlist entries that no
// longer occur, so the allowlist only shrinks. Biome also checks UI/shared imports while editing.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSync, Visitor } from 'rolldown/utils';

// The root manifest enumerates concrete paths. Fail loudly if it starts using glob patterns.
const WORKSPACES = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).workspaces;
if (!WORKSPACES.every((w) => /^(packages|apps)\/[\w-]+$/.test(w))) {
  throw new Error('Update the boundary checker to resolve the new workspace layout.');
}
const DAEMON_MODULES = 'packages/daemon/src/modules';
const UI_SRC = 'packages/ui/src';

/** Cross-module contract files other modules may import besides `<module>/index.ts` (modules/README.md). */
export const DAEMON_CONTRACTS = new Set([
  'agents/backend.ts',
  'agents/launch.ts',
  'agents/env.ts',
  'agents/editPatch.ts',
  'git/runner.ts',
  'sessions/registry.ts',
]);

const SOURCE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|jsx)$/;
const TEST = /\.test\.[cm]?[jt]sx?$/;
const CANDIDATE_EXT = ['.ts', '.tsx', '.mts', '.cts', '.cjs', '.js', '.mjs', '.jsx'];
const DESIGN_PACKAGES = new Set(['react', 'react-dom', '@aieditor/shared']);

const toPosix = (p) => p.split(sep).join('/');

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name === 'dist') return [];
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : SOURCE.test(name) ? [p] : [];
  });
}

// Use the build's parser so strings, comments and formatting cannot invent or hide dependencies.
// A runtime import takes precedence if the same module also supplies types.
function imports(source, file) {
  const { program, errors } = parseSync(file, source);
  if (errors.length) throw new Error(`${file}: ${errors[0].message}`);
  const out = new Map();
  function add(node, typeOnly = false) {
    const spec =
      node?.type === 'TemplateLiteral' && !node.expressions.length
        ? node.quasis[0].value.cooked
        : node?.value;
    if (typeof spec === 'string') out.set(spec, typeOnly && out.get(spec) !== false);
  }
  new Visitor({
    ImportDeclaration(n) {
      add(
        n.source,
        n.importKind === 'type' ||
          (n.specifiers.length > 0 && n.specifiers.every((s) => s.importKind === 'type')),
      );
    },
    ExportNamedDeclaration(n) {
      add(
        n.source,
        n.exportKind === 'type' ||
          (n.specifiers.length > 0 && n.specifiers.every((s) => s.exportKind === 'type')),
      );
    },
    ExportAllDeclaration(n) {
      add(n.source, n.exportKind === 'type');
    },
    ImportExpression(n) {
      add(n.source);
    },
    TSImportType(n) {
      add(n.source, true);
    },
    TSExternalModuleReference(n) {
      add(n.expression);
    },
    CallExpression(n) {
      if (n.callee.type === 'Identifier' && n.callee.name === 'require') add(n.arguments[0]);
    },
  }).visit(program);
  return out;
}

export function importSpecifiers(source) {
  return [...imports(source, 'source.ts').keys()];
}

/** Resolves a relative specifier to a repo-relative file: extensionless, `.js`→`.ts` and directory/index. */
export function resolveRelative(fromRel, spec, exists) {
  const base = posix.normalize(posix.join(posix.dirname(fromRel), spec));
  const stem = base.replace(/\.[cm]?jsx?$/, '');
  const candidates = [
    base,
    ...CANDIDATE_EXT.map((e) => stem + e),
    ...CANDIDATE_EXT.map((e) => `${base}/index${e}`),
  ];
  return candidates.find(exists) ?? base;
}

const packageName = (spec) =>
  spec
    .split('/')
    .slice(0, spec.startsWith('@') ? 2 : 1)
    .join('/');

/** `tabs/agent`, `features/remote`, `shell`, or null when the UI path is not a screen. */
function uiScreen(parts) {
  if (parts[0] === 'shell') return 'shell';
  if ((parts[0] === 'tabs' || parts[0] === 'features') && parts.length > 2) return `${parts[0]}/${parts[1]}`;
  return null;
}

/** Rule broken by the edge `from -> to` (both repo-relative); null when allowed. `to` may be a bare package. */
export function ruleFor(from, to, { bare = false, typeOnly = false } = {}) {
  const workspace = WORKSPACES.find((w) => from.startsWith(`${w}/src/`));
  if (bare && workspace === 'packages/ui' && !TEST.test(from) && isBuiltin(to)) return 'ui-imports-node';
  if (bare && to.startsWith('@aieditor/')) {
    if (workspace === 'packages/shared' || !['@aieditor/shared', '@aieditor/shared/version'].includes(to))
      return 'workspace-import';
    if (workspace === 'packages/ui' && to === '@aieditor/shared/version') return 'ui-imports-node-version';
  }
  if (!bare && WORKSPACES.some((w) => w !== workspace && to.startsWith(`${w}/`))) return 'workspace-import';
  if (!bare && !TEST.test(from) && (TEST.test(to) || to.startsWith(`${workspace}/test/`))) {
    return 'production-imports-test';
  }
  if (workspace === 'packages/daemon' && !bare && to.startsWith(`${DAEMON_MODULES}/`)) {
    if (from === 'packages/daemon/src/daemon.ts' || from === `${DAEMON_MODULES}/index.ts`) return null;
    const f = from.startsWith(`${DAEMON_MODULES}/`) ? from.slice(DAEMON_MODULES.length + 1) : '';
    const t = to.slice(DAEMON_MODULES.length + 1);
    if (t.split('/')[0] === f.split('/')[0]) return null;
    const entry = /^[^/]+\/index\.[cm]?[jt]sx?$/.test(t) || DAEMON_CONTRACTS.has(t);
    return entry ? null : 'daemon-module-internal';
  }
  if (!from.startsWith(`${UI_SRC}/`)) return null;
  const fp = from.slice(UI_SRC.length + 1).split('/');
  const area = fp[0];
  if (bare) {
    if (area === 'design' && packageName(to) === '@aieditor/shared' && !typeOnly)
      return 'design-imports-shared-value';
    if (area !== 'design' || DESIGN_PACKAGES.has(packageName(to))) return null;
    return TEST.test(from) && packageName(to) === 'vitest' ? null : 'design-imports-package';
  }
  if (!to.startsWith(`${UI_SRC}/`)) return null;
  const tp = to.slice(UI_SRC.length + 1).split('/');
  const target = tp[0];
  if (target === 'main.tsx') return 'ui-imports-bootstrap';
  if (area === 'state' && target === 'domains') return 'state-imports-domain';
  const screenAreas = ['tabs', 'features', 'shell'];
  if (area === 'design') return target === 'design' ? null : 'design-imports-app';
  if (area === 'api') return ['state', 'domains', ...screenAreas].includes(target) ? 'api-imports-up' : null;
  if (area === 'domains') return screenAreas.includes(target) ? 'domain-imports-screen' : null;
  if (area === 'state') return screenAreas.includes(target) ? 'state-imports-screen' : null;
  const fromScreen = uiScreen(fp);
  const toScreen = uiScreen(tp);
  if (!fromScreen || !toScreen || fromScreen === toScreen) return null;
  if (fromScreen === 'shell') return null; // the shell mounts screens
  return 'screen-imports-screen';
}

/** Every boundary violation under `root`, sorted, as `{ from, to, rule }` with repo-relative paths. */
export function findViolations(root) {
  const files = WORKSPACES.flatMap((w) => walk(join(root, w, 'src'))).map((f) => toPosix(relative(root, f)));
  const known = new Set(files);
  const exists = (rel) =>
    known.has(rel) || (existsSync(join(root, rel)) && statSync(join(root, rel)).isFile());
  const seen = new Map();
  for (const from of files) {
    for (const [spec, typeOnly] of imports(readFileSync(join(root, from), 'utf8'), from)) {
      // Vite resolves /src from the UI root. Loader queries do not change who owns the file.
      const path = spec.replace(/[?#].*$/, '');
      const uiRoot = from.startsWith(`${UI_SRC}/`) && path.startsWith('/src/');
      const bare = !path.startsWith('.') && !uiRoot;
      const to = uiRoot
        ? resolveRelative(`${UI_SRC}/main.tsx`, path.slice('/src/'.length), exists)
        : bare
          ? path
          : resolveRelative(from, path, exists);
      const rule = ruleFor(from, to, { bare, typeOnly });
      if (rule) seen.set(key({ from, to, rule }), { from, to, rule });
    }
  }
  return [...seen.values()].sort((a, b) => key(a).localeCompare(key(b)));
}

const key = (v) => `${v.from} -> ${v.to}  (${v.rule})`;

/** Compares violations with the allowlist: `unexpected` = new violations, `stale` = entries that no longer occur. */
export function compare(violations, allowlist) {
  const allowed = new Set(allowlist.map(key));
  const actual = new Set(violations.map(key));
  return {
    unexpected: violations.filter((v) => !allowed.has(key(v))),
    stale: allowlist.filter((a) => !actual.has(key(a))),
  };
}

/** Runs the check and returns the report lines and exit code; the CLI below only prints them. */
export function checkBoundaries(root, allowlist) {
  const violations = findViolations(root);
  const { unexpected, stale } = compare(violations, allowlist);
  const lines = [
    ...unexpected.map(key),
    ...stale.map(
      (s) => `${key(s)}  [stale allowlist entry: remove it from scripts/boundaries-allowlist.json]`,
    ),
  ];
  if (lines.length === 0) {
    lines.push(`check:boundaries OK: no new violations (${violations.length} allowlisted debt edges).`);
  } else if (unexpected.length > 0) {
    lines.push('Fix the import (see AGENTS.md "Dependency direction"); do not add it to the allowlist.');
  }
  return { code: unexpected.length + stale.length > 0 ? 1 : 0, lines, violations, unexpected, stale };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolve(process.argv[2] ?? join(here, '..'));
  const allowlist = JSON.parse(readFileSync(join(here, 'boundaries-allowlist.json'), 'utf8'));
  const { code, lines } = checkBoundaries(root, allowlist);
  for (const line of lines) (code ? console.error : console.log)(line);
  process.exitCode = code;
}
