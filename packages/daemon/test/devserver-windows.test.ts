import { describe, expect, it } from 'vitest';
import { isAgentProcess, isDebugPort } from '../src/modules/devserver/detect.ts';
import { parseWindowsListeners } from '../src/modules/devserver/windows.ts';

const row = {
  pid: 45,
  name: 'node.exe',
  command: '"C:\\Program Files\\nodejs\\node.exe" server.js',
  port: 4321,
  address: '::',
  cwd: 'C:\\Projects\\målning test\\',
  started: '133733100000000000',
};

describe('Windows listener snapshot', () => {
  it('keeps the actual directory and process identity, preferring IPv4 for dual stack', () => {
    const { address, ...expected } = row;
    expect(parseWindowsListeners(JSON.stringify([row, { ...row, address: '0.0.0.0' }]))).toEqual([
      { ...expected, cwd: 'C:\\Projects\\målning test', host: '127.0.0.1' },
    ]);
    expect(parseWindowsListeners(JSON.stringify([row]))[0]?.host).toBe('::1');
  });

  it('ignores incomplete ownership and non-local endpoints and rejects a failed scan', () => {
    const rows = [
      { cwd: '' },
      { cwd: 'relative' },
      { pid: 0 },
      { address: 'example.com' },
      { address: '192.0.2.1' },
      { port: 65536 },
      { started: '' },
      { command: null },
    ];
    expect(parseWindowsListeners(JSON.stringify(rows.map((r) => ({ ...row, ...r }))))).toEqual([]);
    expect(() => parseWindowsListeners('')).toThrow();
    expect(() => parseWindowsListeners('{}')).toThrow();
  });

  it('recognises quoted Windows agent and debugger paths', () => {
    expect(
      isAgentProcess('node.exe', '"C:\\Program Files\\node.exe" "C:\\Users\\A B\\codex.js" app-server'),
    ).toBe(true);
    expect(isDebugPort('"node.exe" "--inspect=9228" dev.js', 9228)).toBe(true);
    expect(isDebugPort('"node.exe" "--inspect=9228" dev.js', 4321)).toBe(false);
  });
});
