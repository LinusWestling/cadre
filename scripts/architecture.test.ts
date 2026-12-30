import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DAEMON_CONTRACTS } from './check-boundaries.mjs';

const root = join(import.meta.dirname, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const folders = (area: string) =>
  readdirSync(join(root, area), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

describe('architecture map', () => {
  it('keeps concrete paths in the agent guide usable', () => {
    const paths = [
      ...read('AGENTS.md').matchAll(/`((?:packages|apps|scripts|docs|\.github)\/[^\s`<*>]+)`/g),
    ].map((match) => match[1]);
    expect(paths).toContain('docs/ARCHITECTURE.md');
    expect(paths.filter((path) => !existsSync(join(root, path)))).toEqual([]);
  });

  it.each(['docs/ARCHITECTURE.md', 'docs/architecture-review.md'])('resolves local links from %s', (file) => {
    const paths = [...read(file).matchAll(/\]\(([^)#:\s]+)(?:#[^)]*)?\)/g)].map((match) => match[1]);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((path) => !existsSync(join(root, 'docs', path)))).toEqual([]);
  });

  it('documents each daemon module once and keeps the contract list resolvable', () => {
    const area = 'packages/daemon/src/modules';
    const guide = read(`${area}/README.md`);
    const owners = [...guide.matchAll(/^### `([\w-]+)`/gm)].map((match) => match[1]);
    expect(owners.sort()).toEqual(folders(area));
    for (const contract of DAEMON_CONTRACTS) {
      expect(existsSync(join(root, area, contract)), contract).toBe(true);
      const [owner, file] = contract.split('/');
      const section = guide.split(`### \`${owner}\``)[1].split('\n##')[0];
      expect(section).toContain(`\`${file}\``);
    }
  });

  it('lists every UI domain in its ownership table', () => {
    const area = 'packages/ui/src/domains';
    const owners = [...read(`${area}/README.md`).matchAll(/^\|\s*`([\w-]+)`\s*\|/gm)].map(
      (match) => match[1],
    );
    expect(owners.sort()).toEqual(folders(area));
  });

  it('keeps the import allowlist empty', () => {
    expect(JSON.parse(read('scripts/boundaries-allowlist.json'))).toEqual([]);
  });
});

describe('Settings composition', () => {
  const ui = 'packages/ui/src';
  it('centers every section in the shared, skin-aware Settings panel', () => {
    const css = read(`${ui}/design/settings.css`);
    expect(css).toMatch(/\.settings-body\s*\{[^}]*margin-inline:\s*auto/);
    expect(css).not.toMatch(/\.settings-scroll\s*\{[^}]*background:/);
    expect(read(`${ui}/features/settings/SettingsPage.tsx`)).not.toMatch(/settings\s*!==.*&&\s*\(\s*<header/);
  });

  it('reserves page layout for SettingsPage and group and switch markup for the design kit', () => {
    for (const dir of ['features/settings', 'domains/settings', 'features/remote']) {
      const area = `${ui}/${dir}`;
      for (const name of readdirSync(join(root, area), { recursive: true, encoding: 'utf8' })) {
        const path = `${area}/${name}`;
        if (name.endsWith('.css')) {
          expect(read(path), path).not.toMatch(
            /\.(settings-body|settings-scroll|settings-hd|settings-path)\b/,
          );
        }
        if (!name.endsWith('.tsx') || name.endsWith('.test.tsx')) continue;
        const source = read(path);
        if (name !== 'SettingsPage.tsx') {
          expect(source, path).not.toMatch(/\bsettings-(body|scroll|hd|path)\b/);
        }
        expect(source, path).not.toMatch(/className=["'][^"']*\b(settings-group|seg)\b/);
      }
    }
  });
});
