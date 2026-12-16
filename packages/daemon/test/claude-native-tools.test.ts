import { describe, expect, it } from 'vitest';
import { parseAuthStatus } from '../src/modules/agents/claude-native/backend.ts';
import { changesFromResponse, planFromTodos } from '../src/modules/agents/claude-native/tools.ts';
import { reverseApply } from '../src/modules/agents/editPatch.ts';

const cwd = '/repo';

describe('revertible changes from PostToolUse (native Revert)', () => {
  it('Edit: structuredPatch becomes a patch that reverseApply undoes', () => {
    const before = 'a\nb\nc\nd\n';
    const after = 'a\nB1\nB2\nc\nd\n';
    const [c] =
      changesFromResponse(
        'Edit',
        { file_path: '/repo/src/x.ts', old_string: 'b', new_string: 'B1\nB2' },
        {
          filePath: '/repo/src/x.ts',
          structuredPatch: [
            { oldStart: 1, oldLines: 3, newStart: 1, newLines: 4, lines: [' a', '-b', '+B1', '+B2', ' c'] },
          ],
        },
        cwd,
      ) ?? [];
    expect(c).toMatchObject({ path: 'src/x.ts', additions: 2, deletions: 1, revertible: true });
    expect(reverseApply(after, c?.patch ?? '')).toEqual({ text: before });
  });

  it('Write create: reverting deletes the new file', () => {
    const [c] =
      changesFromResponse(
        'Write',
        { file_path: '/repo/n.md', content: 'x\ny\n' },
        { type: 'create', content: 'x\ny\n', structuredPatch: [] },
        cwd,
      ) ?? [];
    expect(c).toMatchObject({ path: 'n.md', additions: 2, revertible: true });
    expect(reverseApply('x\ny\n', c?.patch ?? '')).toEqual({ deleteFile: true });
  });

  it('unknown shapes, paths outside the checkout and non-edit tools give nothing', () => {
    expect(
      changesFromResponse('Edit', { file_path: '/repo/a' }, { structuredPatch: [{ lines: 'x' }] }, cwd),
    ).toBeUndefined();
    expect(changesFromResponse('Edit', { file_path: '/repo/a' }, 'ok', cwd)).toBeUndefined();
    expect(
      changesFromResponse(
        'Edit',
        { file_path: '/etc/hosts' },
        { structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }] },
        cwd,
      ),
    ).toBeUndefined();
    expect(changesFromResponse('Bash', { command: 'ls' }, { stdout: '' }, cwd)).toBeUndefined();
  });
});

describe('claude auth status --json (2.1.318) → login', () => {
  it('signed in with a subscription: plan only, never email or org', () => {
    const out = JSON.stringify({
      loggedIn: true,
      authMethod: 'claude.ai',
      email: 'someone@example.com',
      orgName: 'Org',
      loginExpiresAt: '2000-01-01T00:00:00Z',
      subscriptionType: 'pro',
    });
    expect(parseAuthStatus(out)).toEqual({ status: 'signed-in', method: 'native', plan: 'Pro' });
  });
  it('includes the login expiry only for supported subscription CLIs and valid dates', () => {
    const auth = (loginExpiresAt: unknown, extra = {}) =>
      JSON.stringify({
        loggedIn: true,
        authMethod: 'claude.ai',
        subscriptionType: 'pro',
        loginExpiresAt,
        ...extra,
      });
    const expected = {
      status: 'signed-in',
      method: 'native',
      plan: 'Pro',
      expiresAt: '2026-05-01T12:30:00.000Z',
    };
    expect(parseAuthStatus(auth('2026-05-01T12:30:00Z'), '2.1.348')).toEqual(expected);
    expect(parseAuthStatus(auth('2026-05-01T12:30:00Z'), '2.2.0')).toEqual(expected);
    expect(parseAuthStatus(auth('2026-05-01T12:30:00Z'), '3.0.0')).toEqual(expected);
    expect(parseAuthStatus(auth('2026-05-01T12:30:00Z'), '2.1.347')).toEqual({
      status: 'signed-in',
      method: 'native',
      plan: 'Pro',
    });
    expect(parseAuthStatus(auth('not a date'), '2.1.348')).toEqual({
      status: 'signed-in',
      method: 'native',
      plan: 'Pro',
    });
    expect(parseAuthStatus(auth('2026-05-01T12:30:00Z'), 'garbled')).toEqual({
      status: 'signed-in',
      method: 'native',
      plan: 'Pro',
    });
    expect(parseAuthStatus(auth('2026-05-01T12:30:00Z', { authMethod: 'console' }), '2.1.348')).toEqual({
      status: 'signed-in',
      method: 'api-key',
      plan: 'Pro',
    });
  });
  it('signed out (exit 1, same JSON), console, and garbage', () => {
    expect(parseAuthStatus('{"loggedIn":false,"authMethod":"none"}')).toEqual({
      status: 'signed-out',
      method: 'native',
    });
    expect(parseAuthStatus('{"loggedIn":true,"authMethod":"console"}')).toEqual({
      status: 'signed-in',
      method: 'api-key',
    });
    expect(parseAuthStatus('error: unknown command')).toEqual({ status: 'unknown', method: 'native' });
    expect(parseAuthStatus(null)).toEqual({ status: 'unknown', method: 'native' });
  });
});

describe('TodoWrite → plan entries', () => {
  it('maps todos with status and activeForm', () => {
    expect(
      planFromTodos('TodoWrite', {
        todos: [
          { content: 'Read', status: 'completed', activeForm: 'Reading' },
          { content: 'Test', status: 'in_progress', activeForm: 'Running tests' },
          { content: 'Ship', status: 'weird' },
          { content: '  ', status: 'pending' },
          null,
        ],
      }),
    ).toEqual([
      { content: 'Read', status: 'completed', activeForm: 'Reading' },
      { content: 'Test', status: 'in_progress', activeForm: 'Running tests' },
      { content: 'Ship', status: 'pending' },
    ]);
  });
  it('ignores other tools and bad input', () => {
    expect(planFromTodos('Bash', { todos: [] })).toBeUndefined();
    expect(planFromTodos('TodoWrite', {})).toBeUndefined();
  });
});
