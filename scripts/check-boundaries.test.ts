import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkBoundaries, findViolations, importSpecifiers } from './check-boundaries.mjs';

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** Temp repo with the given files (repo-relative path → source). */
function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'boundaries-'));
  roots.push(root);
  for (const [rel, src] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), src);
  }
  return root;
}

const M = 'packages/daemon/src/modules';
const U = 'packages/ui/src';
const edges = (root: string) => findViolations(root).map((v) => `${v.from} -> ${v.to} (${v.rule})`);

describe('check-boundaries', () => {
  it('parses static, type-only, re-export, side-effect and dynamic imports', () => {
    const src = [
      "import { a } from './a.ts';",
      'import type {\n  B,\n} from "./b";',
      "export * from './c.js';",
      "import './d.css';",
      "const e = await import('./e');",
    ].join('\n');
    expect(importSpecifiers(src).sort()).toEqual(['./a.ts', './b', './c.js', './d.css', './e']);
  });

  it('reads syntax, including inline imports and CommonJS, without matching strings or comments', () => {
    const source = [
      "// import('comment')",
      `const s = "import('string')"; export { x } from './x';`,
      "type T = import('./t').T; import B = require('./b');",
      "require('./c'); import(`./lazy`);",
    ].join('\n');
    expect(importSpecifiers(source).sort()).toEqual(['./b', './c', './lazy', './t', './x']);
  });

  it('keeps API below state, state below domains and the bootstrap above screens', () => {
    const root = fixture({
      [`${U}/api/hooks.ts`]: "import '../state/app';",
      [`${U}/state/app.tsx`]: "import '../domains/git/data'; import '../api/hooks';",
      [`${U}/domains/git/data.ts`]: "import '../../state/app';",
      [`${U}/tabs/a/A.tsx`]: "import '../../main';",
      [`${U}/main.tsx`]: "import './tabs/a/A';",
    });
    expect(edges(root)).toEqual([
      `${U}/api/hooks.ts -> ${U}/state/app.tsx (api-imports-up)`,
      `${U}/state/app.tsx -> ${U}/domains/git/data.ts (state-imports-domain)`,
      `${U}/tabs/a/A.tsx -> ${U}/main.tsx (ui-imports-bootstrap)`,
    ]);
  });

  it('keeps design imports of shared type-only, including named re-exports', () => {
    const root = fixture({
      [`${U}/design/types.ts`]:
        "import type { X } from '@aieditor/shared'; export { type Y } from '@aieditor/shared';",
      [`${U}/design/value.ts`]: "import { type X, y } from '@aieditor/shared';",
    });
    expect(edges(root)).toEqual([`${U}/design/value.ts -> @aieditor/shared (design-imports-shared-value)`]);
  });

  it('checks workspace imports in every source tree and isolates test helpers', () => {
    const root = fixture({
      'apps/desktop/src/preload.cts': "require('@aieditor/daemon/private');",
      'packages/daemon/src/server/ws.ts': "import '../../../ui/src/main'; import '../modules/git/ops.ts';",
      'packages/daemon/src/core/log.ts': "import '../../test/support/tmp';",
      'packages/mock-agent/src/cli.ts': "import '@aieditor/ui';",
      'packages/shared/src/a.ts': "export * from '@aieditor/daemon';",
      [`${U}/main.tsx`]: "import '@aieditor/shared'; import '@aieditor/shared/version';",
      [`${U}/api/a.test.ts`]: "import '../../test/support/fakeApi';",
    });
    expect(edges(root)).toEqual([
      'apps/desktop/src/preload.cts -> @aieditor/daemon/private (workspace-import)',
      'packages/daemon/src/core/log.ts -> packages/daemon/test/support/tmp (production-imports-test)',
      `packages/daemon/src/server/ws.ts -> ${M}/git/ops.ts (daemon-module-internal)`,
      `packages/daemon/src/server/ws.ts -> ${U}/main.tsx (workspace-import)`,
      'packages/mock-agent/src/cli.ts -> @aieditor/ui (workspace-import)',
      'packages/shared/src/a.ts -> @aieditor/daemon (workspace-import)',
      `${U}/main.tsx -> @aieditor/shared/version (ui-imports-node-version)`,
    ]);
  });

  it('checks Vite source-root imports and query suffixes, and keeps Node out of browser code', () => {
    const root = fixture({
      [`${U}/tabs/a/A.tsx`]: "import '/src/features/sample/Panel?raw'; import 'node:fs';",
      [`${U}/features/sample/Panel.tsx`]: '',
      [`${U}/state/read.test.ts`]: "import 'node:fs';",
      [`${U}/api/loader.ts`]: "import '../state/app.tsx?raw';",
      [`${U}/state/app.tsx`]: '',
      'packages/daemon/src/main.ts':
        "import '@aieditor/shared/src/index.ts'; import '@aieditor/shared/version';",
    });
    expect(edges(root)).toEqual([
      'packages/daemon/src/main.ts -> @aieditor/shared/src/index.ts (workspace-import)',
      `${U}/api/loader.ts -> ${U}/state/app.tsx (api-imports-up)`,
      `${U}/tabs/a/A.tsx -> node:fs (ui-imports-node)`,
      `${U}/tabs/a/A.tsx -> ${U}/features/sample/Panel.tsx (screen-imports-screen)`,
    ]);
  });

  it('flags a daemon module importing another module internal file', () => {
    const root = fixture({
      [`${M}/sessions/x.ts`]: "import { y } from '../agents/claude-native/subagent.ts';",
      [`${M}/agents/claude-native/subagent.ts`]: 'export const y = 1;',
    });
    expect(edges(root)).toEqual([
      `${M}/sessions/x.ts -> ${M}/agents/claude-native/subagent.ts (daemon-module-internal)`,
    ]);
  });

  it('allows module entry points, contract files, own-module files and the composition root', () => {
    const root = fixture({
      [`${M}/sessions/x.ts`]: [
        "import { a } from '../agents';", // directory → agents/index.ts
        "import type { B } from '../agents/backend';", // extensionless contract
        "import { c } from '../git/runner.js';",
        "import { d } from './own/inner.ts';",
      ].join('\n'),
      [`${M}/agents/index.ts`]: '',
      [`${M}/agents/backend.ts`]: '',
      [`${M}/git/runner.ts`]: '',
      [`${M}/sessions/own/inner.ts`]: '',
      [`${M}/index.ts`]: "import { z } from './agents/claude-native/deep.ts';",
      [`${M}/agents/claude-native/deep.ts`]: '',
    });
    expect(edges(root)).toEqual([]);
  });

  it('flags design importing the app or a foreign package', () => {
    const root = fixture({
      [`${U}/design/Kit.tsx`]: "import { useX } from '../domains/sessions/data';\nimport z from 'zod';",
      [`${U}/domains/sessions/data.ts`]: '',
    });
    expect(edges(root)).toEqual([
      `${U}/design/Kit.tsx -> ${U}/domains/sessions/data.ts (design-imports-app)`,
      `${U}/design/Kit.tsx -> zod (design-imports-package)`,
    ]);
  });

  it('flags domains importing a screen, including from test files', () => {
    const root = fixture({
      [`${U}/domains/agents/launch.test.ts`]: "import { f } from '../../tabs/agent/sidebar';",
      [`${U}/tabs/agent/sidebar.ts`]: '',
    });
    expect(edges(root)).toEqual([
      `${U}/domains/agents/launch.test.ts -> ${U}/tabs/agent/sidebar.ts (domain-imports-screen)`,
    ]);
  });

  it('flags a screen importing another screen but lets the shell mount screens', () => {
    const root = fixture({
      [`${U}/tabs/a/A.tsx`]: "import { B } from '../b/B';\nimport { s } from '../../state/app';",
      [`${U}/tabs/b/B.tsx`]: '',
      [`${U}/state/app.tsx`]: '',
      [`${U}/shell/Shell.tsx`]: "import { A } from '../tabs/a/A';\nimport { P } from '../features/sample/P';",
      [`${U}/features/sample/P.tsx`]: "import { A } from '../../tabs/a/A';",
    });
    expect(edges(root)).toEqual([
      `${U}/features/sample/P.tsx -> ${U}/tabs/a/A.tsx (screen-imports-screen)`,
      `${U}/tabs/a/A.tsx -> ${U}/tabs/b/B.tsx (screen-imports-screen)`,
    ]);
  });

  it('fails on new violations and on stale allowlist entries, passes when they match', () => {
    const root = fixture({
      [`${U}/tabs/a/A.tsx`]: "import { B } from '../b/B';",
      [`${U}/tabs/b/B.tsx`]: '',
    });
    const entry = { from: `${U}/tabs/a/A.tsx`, to: `${U}/tabs/b/B.tsx`, rule: 'screen-imports-screen' };
    const stale = { from: `${U}/tabs/b/B.tsx`, to: `${U}/tabs/a/A.tsx`, rule: 'screen-imports-screen' };

    expect(checkBoundaries(root, [entry]).code).toBe(0);

    const missing = checkBoundaries(root, []);
    expect(missing.code).toBe(1);
    expect(missing.lines[0]).toBe(`${entry.from} -> ${entry.to}  (screen-imports-screen)`);

    const withStale = checkBoundaries(root, [entry, stale]);
    expect(withStale.code).toBe(1);
    expect(withStale.stale).toEqual([stale]);
  });
});
