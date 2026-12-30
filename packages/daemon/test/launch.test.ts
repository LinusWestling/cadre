import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type BackendId, envVar, HARNESSES, harnessLogin, installArgv, installLine } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { loginCommand } from '../src/modules/agents/acp/backend.ts';
import { ACP_PROFILES } from '../src/modules/agents/acp/profiles.ts';
import {
  MockAgentsRefused,
  resolveAccountLaunch,
  resolveLaunch,
  splitCommand,
  unwrapCmdShim,
} from '../src/modules/agents/launch.ts';
import { tempDir } from './support/tmp.ts';

const MOCK = { [envVar('MOCK_AGENTS')]: '1' };

describe('resolveLaunch: real CLIs', () => {
  it('finds the CLI on PATH and adds the research flags', async () => {
    const bin = await tempDir();
    for (const c of ['claude-agent-acp', 'kimi']) {
      writeFileSync(path.join(bin, c), '#!/bin/sh\n');
      chmodSync(path.join(bin, c), 0o755);
    }
    const env = { PATH: bin };
    expect(resolveLaunch('claude-acp', { env })).toMatchObject({
      command: path.join(bin, 'claude-agent-acp'),
      args: ['--hide-claude-auth'],
      mock: false,
      installed: true,
      source: 'path',
    });
    expect(resolveLaunch('kimi-acp', { env }).args).toEqual(['acp']);
    expect(resolveLaunch('antigravity-acp', { env })).toMatchObject({
      command: 'agy',
      args: ['acp'],
      installed: false,
      source: 'missing',
    });
    expect(resolveLaunch('gemini-cli-acp', { env }).args).toEqual(['--acp']);
  });

  it('finds a CLI its installer put outside PATH (Antigravity in ~/.local/bin)', async () => {
    const home = await tempDir();
    mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
    writeFileSync(path.join(home, '.local', 'bin', 'agy'), '#!/bin/sh\n');
    chmodSync(path.join(home, '.local', 'bin', 'agy'), 0o755);
    expect(resolveLaunch('antigravity-acp', { env: { PATH: await tempDir(), HOME: home } })).toMatchObject({
      command: path.join(home, '.local', 'bin', 'agy'),
      args: ['acp'],
      installed: true,
      source: 'path',
    });
  });

  it('uses the settings override (path with spaces, own args)', async () => {
    const dir = path.join(await tempDir(), 'my tools');
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'kimi'), '');
    const r = resolveLaunch('kimi-acp', {
      env: { PATH: '' },
      commandOverride: `"${dir}/kimi" acp --verbose`,
    });
    expect(r).toMatchObject({
      command: path.join(dir, 'kimi'),
      args: ['acp', '--verbose'],
      source: 'settings',
    });
    expect(splitCommand(`'a b' c "d e"`)).toEqual(['a b', 'c', 'd e']);
  });

  it.each([
    ['grok-acp', 'grok', ['agent', 'stdio'], ['grok', 'login']],
    ['muse-acp', 'muse', ['acp'], ['muse', 'login']],
    ['copilot-acp', 'copilot', ['--acp', '--stdio'], ['copilot', 'login']],
    ['mistral-acp', 'vibe-acp', [], ['vibe', '--setup']],
  ] as const)('resolves %s for ACP and signs in outside server mode', (id, command, args, login) => {
    expect(resolveLaunch(id, { env: { PATH: '' } })).toMatchObject({ command, args, installed: false });
    expect(harnessLogin(id)).toEqual(login);
  });

  it('shows the corresponding PowerShell or uv install command on Windows', () => {
    for (const id of ['grok-acp', 'muse-acp'] as const) {
      expect(installArgv(id, true)).toEqual([
        'powershell.exe',
        '-NoProfile',
        '-Command',
        installLine(id, true),
      ]);
      expect(installLine(id, true)).toContain('install.ps1');
      expect(installLine(id)).toContain('install.sh');
    }
    expect(installLine('mistral-acp', true)).toBe('uv tool install --python 3.14 mistral-vibe');
    expect(installLine('copilot-acp', true)).toBe('npm install -g @github/copilot');
  });

  it('keeps the CLI location and wrapper when switching from ACP to interactive setup', () => {
    const command = path.join('custom bin', 'vibe-acp');
    expect(loginCommand(ACP_PROFILES['mistral-acp'], { command, args: [], mock: false }, [])).toEqual([
      path.join('custom bin', 'vibe'),
      '--setup',
    ]);
    expect(
      harnessLogin('copilot-acp', { command: 'node', args: ['copilot.js', '--acp', '--stdio'] }),
    ).toEqual(['node', 'copilot.js', 'login']);
    expect(harnessLogin('grok-acp', { command: '/custom/grok', args: ['agent', 'stdio'] })).toEqual([
      '/custom/grok',
      'login',
    ]);
  });

  it.each([
    ['muse-acp', '/usr/bin/env muse acp --verbose', ['muse']],
    ['grok-acp', '/usr/bin/env grok agent stdio --verbose', ['grok']],
    ['muse-acp', 'wrapper acp /opt/bin/muse acp --verbose', ['acp', '/opt/bin/muse']],
    ['grok-acp', 'wrapper agent stdio grok agent stdio --verbose', ['agent', 'stdio', 'grok']],
  ] as const)(
    'removes only the %s server subcommand from a settings wrapper',
    (id, commandOverride, prefix) => {
      const launch = resolveLaunch(id, { env: { PATH: '' }, commandOverride });
      expect(loginCommand(ACP_PROFILES[id], launch, [])).toEqual([
        launch.command,
        ...prefix,
        '--verbose',
        'login',
      ]);
    },
  );

  it('keeps the Muse mock wrapper’s acp subcommand for sign-in', () => {
    const launch = resolveLaunch('muse-acp', { env: MOCK, packaged: false });
    expect(loginCommand(ACP_PROFILES['muse-acp'], launch, [])).toEqual([
      launch.command,
      ...launch.args,
      'login',
    ]);
  });

  it('resolves MiniMax Code from the official installer directory and launches mcode acp', async () => {
    const home = await tempDir();
    const bin = path.join(home, '.minimax-code', 'bin');
    const mcode = path.join(bin, process.platform === 'win32' ? 'mcode.exe' : 'mcode');
    const env = { PATH: '', HOME: home };
    expect(resolveLaunch('minimax-acp', { env })).toMatchObject({
      command: 'mcode',
      args: ['acp'],
      installed: false,
      source: 'missing',
    });
    mkdirSync(bin, { recursive: true });
    writeFileSync(mcode, '');
    chmodSync(mcode, 0o755);
    expect(resolveLaunch('minimax-acp', { env })).toMatchObject({
      command: mcode,
      args: ['acp'],
      installed: true,
      source: 'path',
    });
    expect(resolveLaunch('minimax-acp', { env: MOCK, packaged: false }).args.slice(-5)).toEqual([
      'acp',
      '--as',
      'minimax',
      '--backend',
      'minimax-acp',
    ]);
  });

  it('signs in to MiniMax with `mcode login`, keeping the launch override’s options', () => {
    expect(harnessLogin('minimax-acp')).toEqual(['mcode', 'login', '--region', 'global']);
    expect(harnessLogin('minimax-acp', { command: '/x/mcode', args: ['acp', '--profile', 'work'] })).toEqual([
      '/x/mcode',
      '--profile',
      'work',
      'login',
      '--region',
      'global',
    ]);
  });

  it('uses the same MiniMax profile when asking its terminal for plan usage', async () => {
    const dir = await tempDir();
    const mcode = path.join(dir, 'mcode');
    writeFileSync(mcode, '');
    expect(resolveAccountLaunch('minimax', `"${mcode}" acp --profile acp`, { PATH: dir })).toMatchObject({
      command: mcode,
      args: ['--profile', 'acp', '/usage'],
      installed: true,
    });
    expect(resolveAccountLaunch('minimax', undefined, MOCK)).toBeNull();
  });
});

describe('unwrapCmdShim: npm .cmd wrappers (Windows)', () => {
  const EXE_SHIM = [
    '@ECHO off',
    'GOTO start',
    ':find_dp0',
    'SET dp0=%~dp0',
    'EXIT /b',
    ':start',
    'SETLOCAL',
    'CALL :find_dp0',
    '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*',
  ].join('\r\n');
  const JS_SHIM = [
    '@ECHO off',
    'SETLOCAL',
    'CALL :find_dp0',
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ') ELSE (',
    '  SET "_prog=node"',
    ')',
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\agent\\dist\\index.js" %*',
  ].join('\r\n');

  it('returns the .exe an npm wrapper calls', async () => {
    const dir = await tempDir();
    const exe = path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    mkdirSync(path.dirname(exe), { recursive: true });
    writeFileSync(exe, '');
    writeFileSync(path.join(dir, 'claude.cmd'), EXE_SHIM);
    expect(unwrapCmdShim(path.join(dir, 'claude.cmd'))).toEqual({ command: exe, args: [] });
  });

  it('returns node plus the script for a Node CLI, preferring a node.exe beside the wrapper', async () => {
    const dir = await tempDir();
    const script = path.join(dir, 'node_modules', 'agent', 'dist', 'index.js');
    mkdirSync(path.dirname(script), { recursive: true });
    writeFileSync(script, '');
    writeFileSync(path.join(dir, 'agent.cmd'), JS_SHIM);
    expect(unwrapCmdShim(path.join(dir, 'agent.cmd'))?.args).toEqual([script]);
    writeFileSync(path.join(dir, 'node.exe'), '');
    expect(unwrapCmdShim(path.join(dir, 'agent.cmd'))).toEqual({
      command: path.join(dir, 'node.exe'),
      args: [script],
    });
  });

  it('gives up on anything else', async () => {
    const dir = await tempDir();
    writeFileSync(path.join(dir, 'odd.cmd'), '@echo hi %*');
    expect(unwrapCmdShim(path.join(dir, 'odd.cmd'))).toBeNull();
    expect(unwrapCmdShim(path.join(dir, 'missing.cmd'))).toBeNull();
    writeFileSync(path.join(dir, 'gone.cmd'), EXE_SHIM);
    expect(unwrapCmdShim(path.join(dir, 'gone.cmd'))).toBeNull();
  });

  it.runIf(process.platform === 'win32')('resolveLaunch never hands back a .cmd it can unwrap', async () => {
    const dir = await tempDir();
    const exe = path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    mkdirSync(path.dirname(exe), { recursive: true });
    writeFileSync(exe, '');
    writeFileSync(path.join(dir, 'claude.cmd'), EXE_SHIM);
    expect(resolveLaunch('claude-native', { env: { PATH: dir } })).toMatchObject({
      command: exe,
      args: [],
      installed: true,
      source: 'path',
    });
  });
});

describe('resolveLaunch: mock agents', () => {
  it('maps every ACP backend to the mock persona and claude-native to claude-tui', () => {
    const r = resolveLaunch('codex-acp', { env: MOCK, packaged: false });
    expect(r.mock).toBe(true);
    expect(r.args.slice(-5)).toEqual(['acp', '--as', 'codex', '--backend', 'codex-acp']);
    expect(r.args).toContain('--conditions=development');
    expect(resolveLaunch('antigravity-acp', { env: MOCK, packaged: false }).args.slice(-4)).toEqual([
      '--as',
      'gemini',
      '--backend',
      'antigravity-acp',
    ]);
    expect(resolveLaunch('claude-native', { env: MOCK, packaged: false }).args.at(-1)).toBe('claude-tui');
  });

  it('is refused in a packaged build', () => {
    expect(() => resolveLaunch('kimi-acp', { env: MOCK, packaged: true })).toThrow(MockAgentsRefused);
    expect(() => resolveLaunch('kimi-acp', { env: { ...MOCK, [envVar('PACKAGED')]: '1' } })).toThrow(
      MockAgentsRefused,
    );
    expect(() =>
      resolveLaunch('kimi-acp', { env: MOCK, packaged: false, mockEntry: '/nope/cli.ts' }),
    ).toThrow(/not a dev checkout/);
  });

  it('the resolved command really starts an ACP agent', async () => {
    const r = resolveLaunch('kimi-acp', { env: { ...MOCK, MOCK_SPEED: '0' }, packaged: false });
    const child = spawn(r.command, r.args, {
      env: { ...process.env, ...r.env },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } })}\n`,
    );
    const line = await new Promise<string>((resolve) => child.stdout.once('data', (d) => resolve(String(d))));
    child.kill();
    const res = JSON.parse(line) as { result: { agentInfo: { name: string }; protocolVersion: number } };
    expect(res.result.protocolVersion).toBe(1);
    expect(res.result.agentInfo.name).toBe('kimi-code');
  });
});

describe('harness registry', () => {
  it('gives every backend a launch and an install, and a sign-in unless it is API-key only', () => {
    for (const id of Object.keys(HARNESSES) as BackendId[]) {
      const h = HARNESSES[id];
      expect(h.launch.command, id).toMatch(/\S/);
      expect(h.install.argv?.length || h.install.url, id).toBeTruthy();
      expect(installLine(id), id).toMatch(/\S/);
      if (id !== 'claude-acp') expect(harnessLogin(id), id).toBeTruthy();
    }
    expect(harnessLogin('kimi-acp', { command: '/x/kimi', args: ['acp'] })).toEqual([
      '/x/kimi',
      'acp',
      '--login',
    ]);
    expect(installLine('antigravity-acp')).toBe(
      'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    );
  });
});
