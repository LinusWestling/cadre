import type { ConnectorCheck } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { type ConnectorDraft, EMPTY_DRAFT } from './logic.ts';
import { testSetup } from './useTestedSave.ts';

const ok: ConnectorCheck = { ok: true, kind: 'ok', message: 'Connected.', tools: ['search'] };
const notMcp: ConnectorCheck = { ok: false, kind: 'not_mcp', message: 'Not an MCP server.', tools: null };
const noAnswer: ConnectorCheck = { ok: false, kind: 'no_answer', message: 'No answer.', tools: null };

const remote: ConnectorDraft = {
  ...EMPTY_DRAFT,
  name: 'docs',
  transport: 'http',
  url: 'https://example.test/mcp',
};
const local: ConnectorDraft = {
  ...EMPTY_DRAFT,
  name: 'docs',
  transport: 'stdio',
  command: 'npx -y some-server',
};

/** Answers each try from `replies`, in order, and remembers the draft it was asked about. */
const tester = (...replies: ConnectorCheck[]) => {
  const asked: ConnectorDraft[] = [];
  return {
    asked,
    test: async (d: ConnectorDraft) => {
      asked.push(d);
      return replies[asked.length - 1] ?? noAnswer;
    },
  };
};

it('asks an address a second time over sse when the server only speaks the older way', async () => {
  const { asked, test } = tester(notMcp, ok);
  const result = await testSetup(remote, test);
  expect(asked.map((d) => d.transport)).toEqual(['http', 'sse']);
  expect(asked[1]).toMatchObject({ name: 'docs', url: 'https://example.test/mcp', transport: 'sse' });
  expect(result.draft.transport).toBe('sse');
  expect(result.check).toBe(ok);
});

it('keeps what was entered and the first answer when the second try fails too', async () => {
  const { asked, test } = tester(notMcp, noAnswer);
  const result = await testSetup(remote, test);
  expect(asked).toHaveLength(2);
  expect(result.draft).toEqual(remote);
  expect(result.check).toBe(notMcp);
});

it('asks once when the server answers', async () => {
  const { asked, test } = tester(ok);
  const result = await testSetup(remote, test);
  expect(asked).toEqual([remote]);
  expect(result).toEqual({ draft: remote, check: ok });
});

it('asks once when the failure is something else', async () => {
  for (const check of [noAnswer, { ...notMcp, kind: 'sign_in' as const }]) {
    const { asked, test } = tester(check);
    const result = await testSetup(remote, test);
    expect(asked, check.kind).toEqual([remote]);
    expect(result, check.kind).toEqual({ draft: remote, check });
  }
});

it('never asks a command or an sse address a second time', async () => {
  for (const draft of [local, { ...remote, transport: 'sse' as const }]) {
    const { asked, test } = tester(notMcp, ok);
    const result = await testSetup(draft, test);
    expect(asked, draft.transport).toEqual([draft]);
    expect(result, draft.transport).toEqual({ draft, check: notMcp });
  }
});

it('does not probe disabled commands or endpoints', async () => {
  const { asked, test } = tester(ok);
  for (const draft of [local, remote]) {
    const off = { ...draft, enabled: false };
    await expect(testSetup(off, test)).resolves.toEqual({ draft: off, check: undefined });
  }
  expect(asked).toEqual([]);
});
