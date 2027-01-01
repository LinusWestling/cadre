import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as app from '../../packages/shared/src/app.ts';
import { BETA_FEED, buildConfig } from './builder-config.mjs';

/**
 * scripts/install.ps1 is a standalone PowerShell file: it cannot import the product constants, the
 * electron-builder config or the release workflow, so this test holds the three together. The script is
 * not run here (the test step has no PowerShell): these are checks on its text.
 */
const read = (rel: string) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const script = read('scripts/install.ps1');
const workflow = read('.github/workflows/release.yml');
const readme = read('README.md');
const repo = (JSON.parse(read('package.json')) as { repository: string }).repository.replace(/^github:/, '');
/** The script without its comments: what PowerShell runs. */
const code = script
  .split(/\r?\n/)
  .filter((l) => !l.trim().startsWith('#'))
  .join('\n');
const assigned = (name: string) => code.match(new RegExp(`\\$${name} = '([^']*)'`))?.[1];

/** A PowerShell `-like` pattern with `$file` filled in, as a RegExp. */
function like(pattern: string, file = `${app.APP_NAME}-Setup`): RegExp {
  const filled = pattern.replaceAll('$file', file);
  const escaped = filled.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

/** An electron-builder `artifactName` template with its macros filled in. */
function artifact(template: string, ext: string, arch = 'x64', os = 'win'): string {
  const values: Record<string, string> = { productName: app.APP_NAME, version: '1.2.3', arch, os, ext };
  return template.replace(/\$\{(\w+)\}/g, (_m, key: string) => values[key] ?? '');
}

it('links the README to the public download section and hosted screenshot', () => {
  const site = `https://${app.APP_SLUG}.norrbits.com`;
  expect(readme).toContain(`[Download ${app.APP_NAME}](${site}/#download)`);
  expect(readme).toContain(`](${site}/workspace.png)`);
});

describe('scripts/install.ps1', () => {
  it('names the product and the repository as the rest of the repo does (D20)', () => {
    expect(assigned('app')).toBe(app.APP_NAME);
    expect(assigned('repo')).toBe(repo);
    expect(code).toContain('https://api.github.com/repos/$repo/releases/latest');
  });

  it('picks the NSIS installer electron-builder names, and nothing else in a release', () => {
    const pattern = code.match(/\.name -like "([^"]+)"/)?.[1];
    expect(pattern).toBeDefined();
    const matches = like(pattern as string);
    const cfg = buildConfig(app, { env: {}, version: '1.2.3' });
    const installer = artifact(cfg.nsis.artifactName, 'exe');
    expect(installer).toContain('1.2.3');
    expect(matches.test(installer)).toBe(true);
    for (const other of [
      `${installer}.blockmap`,
      `${installer}.sha256`,
      'install.ps1',
      'latest.yml',
      artifact(cfg.artifactName, 'dmg', 'arm64', 'mac'),
      artifact(cfg.artifactName, 'zip', 'arm64', 'mac'),
      artifact(cfg.appImage.artifactName, 'AppImage', 'x86_64'),
    ]) {
      expect(matches.test(other), other).toBe(false);
    }
  });

  it('installs the beta from its own releases when the workflow publishes it with one', () => {
    expect(assigned('channel')).toBe('stable');
    expect(workflow).toContain(`sed -i "s/channel = 'stable'/channel = 'beta'/" install.ps1`);
    const pattern = code.match(/\.name -like "([^"]+)"/)?.[1] as string;
    const beta = artifact(buildConfig(app, { env: {}, version: '1.2.3-beta.4' }).nsis.artifactName, 'exe');
    expect(like(pattern, `${app.APP_NAME}-Beta-Setup`).test(beta)).toBe(true);
    expect(like(pattern).test(beta)).toBe(false);
    expect(code).toContain('$file = "$app-Beta-Setup"');
  });

  it('checks the SHA-256 file the release workflow publishes, and the workflow attaches the script', () => {
    expect(code).toContain('"$($installer.name).sha256"');
    expect(code).toContain('Get-FileHash -LiteralPath $exe -Algorithm SHA256');
    expect(workflow).toContain('> "$f.sha256"');
    expect(workflow).toContain('apps/desktop/release/*-Setup-*.exe.sha256');
    expect(workflow).toContain('cp ../../../scripts/install.ps1 install.ps1');
    expect(workflow).toContain('apps/desktop/release/install.ps1');
  });

  it('fails closed: the installer starts only after every check, and each failed check throws', () => {
    const start = code.indexOf('Start-Process');
    expect(start).toBeGreaterThan(0);
    expect(code.indexOf('Start-Process', start + 1)).toBe(-1);
    for (const check of [
      '$installers.Count -ne 1',
      '-not $checksum',
      "$expected -notmatch '^[0-9a-f]{64}$'",
      '$actual -ne $expected',
    ]) {
      const at = code.indexOf(check);
      expect(at, check).toBeGreaterThan(0);
      expect(at, check).toBeLessThan(start);
      expect(code.slice(at, at + 400), check).toMatch(/\bthrow\b/);
    }
    expect(code).toContain("$ErrorActionPreference = 'Stop'");
  });

  it('is safe to pipe into iex: one function, called on the last line, plain ASCII', () => {
    const lines = code.split('\n').filter((l) => l.trim() !== '');
    const fn = `Install-${app.APP_NAME}`;
    expect(lines[0]).toBe(`function ${fn} {`);
    expect(lines.at(-1)).toBe(fn);
    expect(lines.at(-2)).toBe('}');
    // Nothing else at the top level: every other line is indented inside the function.
    expect(lines.slice(1, -2).every((l) => l.startsWith('    '))).toBe(true);
    expect([...script].every((ch) => ch.charCodeAt(0) < 128)).toBe(true);
    // `exit` would close the PowerShell window the line was pasted into.
    expect(code).not.toMatch(/\bexit\b/i);
  });

  it('touches no Windows security setting and never asks for administrator rights', () => {
    const forbidden = [
      'ExecutionPolicy',
      'Bypass',
      'Unblock-File',
      'MpPreference',
      'Zone.Identifier',
      'RunAs',
      'ItemProperty',
      'reg add',
      'Invoke-Expression',
      'iex ',
      'EncodedCommand',
      'CertificateValidationCallback',
      'SkipCertificateCheck',
      'http://',
    ];
    const lower = code.toLowerCase();
    expect(forbidden.filter((word) => lower.includes(word.toLowerCase()))).toEqual([]);
    // TLS: the only thing set is the protocol list (to add 1.2), and it is put back at the end.
    const members = code.match(/\[Net\.ServicePointManager\]::\w+/g) ?? [];
    expect(members.length).toBeGreaterThan(0);
    expect(members.every((m) => m.endsWith('::SecurityProtocol'))).toBe(true);
    expect(code).toContain('[Net.ServicePointManager]::SecurityProtocol = $tlsBefore\n');
  });

  it('the README and the script give the same one-line install, for this repository', () => {
    const line = `irm https://github.com/${repo}/releases/latest/download/install.ps1 | iex`;
    expect(readme).toContain(line);
    expect(script).toContain(line);
    const beta = `irm https://github.com/${repo}/releases/download/${BETA_FEED}/install.ps1 | iex`;
    expect(readme).toContain(beta);
    expect(script).toContain(beta);
  });
});
