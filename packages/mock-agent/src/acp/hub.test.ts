import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { fillArgs } from '../scenario/hub.ts';
import { parseScenarioTag, pickScenario } from '../scenarios.ts';
import { fakeHubServer, startInProcess } from '../testing.ts';

const dirs: string[] = [];
const clients: ReturnType<typeof startInProcess>[] = [];
function cwd(): string {
  const d = mkdtempSync(path.join(os.tmpdir(), 'mock-hub-cwd-'));
  dirs.push(d);
  writeFileSync(path.join(d, 'README.md'), '# t\n\n## Run\n');
  return d;
}
afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function start(as: string) {
  const client = startInProcess({ as });
  clients.push(client);
  return client;
}

async function run(as: string, text: string, hubEnv: Record<string, string> = {}, withHub = true) {
  const c = start(as);
  await c.initialize();
  const { sessionId } = await c.newSession(cwd(), withHub ? [fakeHubServer(hubEnv)] : []);
  const res = await c.prompt(sessionId, text);
  const calls = c.of(sessionId, 'tool_call');
  const updates = c.of(sessionId, 'tool_call_update');
  const done = (id: string) => updates.filter((u) => u.toolCallId === id).at(-1);
  return { c, sessionId, res, calls, done };
}

describe('hub calls over MCP (fake hub)', () => {
  it('saved results and cleanup are scoped to one agent instance', () => {
    const a = start('codex');
    const b = start('codex');
    a.agent.hubSavedResults('shared-id').value = 'a';
    b.agent.hubSavedResults('shared-id').value = 'b';
    a.agent.closeHubClients();
    expect(a.agent.hubSavedResults('shared-id')).toEqual({});
    expect(b.agent.hubSavedResults('shared-id')).toEqual({ value: 'b' });
  });

  it('hub-spawn: spawn → started → wait → report', async () => {
    const { res, calls, done } = await run('codex', '#scenario:hub-spawn');
    expect(res.stopReason).toBe('end_turn');
    expect(calls.map((t) => t.title)).toEqual(['Spawn: Verify curve (Gemini)', 'Wait for Verify curve']);
    const spawn = done(calls[0]?.toolCallId as string);
    expect(spawn).toMatchObject({
      status: 'completed',
      rawOutput: { status: 'started', session_id: 'fake-child-1' },
    });
    expect(calls[1]?.rawInput).toEqual({ session_id: 'fake-child-1', timeout_s: 45 });
    expect(done(calls[1]?.toolCallId as string)?.rawOutput).toMatchObject({ finished: true });
  });

  it('spawn task carries the child scenario tag', async () => {
    const { calls } = await run('codex', '#scenario:hub-spawn');
    const task = (calls[0]?.rawInput as { task: string } | undefined)?.task ?? '';
    expect(parseScenarioTag(task).name).toBe('hub-report');
  });

  it('hub-spawn-kimi: pending → wait({request_id}) → started', async () => {
    const { calls, done } = await run('claude', '#scenario:hub-spawn-kimi');
    expect(calls.map((t) => t.title)).toEqual(['Spawn: Remove legacy chart (Kimi)', 'wait for approval']);
    expect(done(calls[0]?.toolCallId as string)?.rawOutput).toMatchObject({ status: 'pending' });
    expect(calls[1]?.rawInput).toEqual({ request_id: 'fake-req-1' });
    expect(done(calls[1]?.toolCallId as string)?.rawOutput).toMatchObject({ status: 'started' });
  });

  it('wait is called again after timed_out', async () => {
    const { calls } = await run('codex', '#scenario:hub-spawn', { FAKE_HUB_SLOW: '1' });
    expect(calls.map((t) => t.title)).toEqual([
      'Spawn: Verify curve (Gemini)',
      'Wait for Verify curve',
      'Wait for Verify curve',
    ]);
  });

  it('hub-read: list_sessions result feeds read_session', async () => {
    const { calls, done } = await run('gemini', '#scenario:hub-read');
    expect(calls[1]?.rawInput).toEqual({ session_id: 'fake-other', last: 50 });
    expect(done(calls[1]?.toolCallId as string)?.status).toBe('completed');
  });

  it('hub-message: send_message to the other session', async () => {
    const { calls, done } = await run('kimi', '#scenario:hub-message');
    expect(calls[1]?.rawInput).toMatchObject({ session_id: 'fake-other' });
    expect(done(calls[1]?.toolCallId as string)?.rawOutput).toEqual({
      delivered: true,
      started: true,
      state: 'running',
      session_id: 'fake-other',
    });
  });

  it('depth 2: spawn is a failed tool call, the turn goes on and reports', async () => {
    const { res, calls, done } = await run('codex', '#scenario:hub-deep-grandchild', { FAKE_HUB_DEPTH: '2' });
    expect(res.stopReason).toBe('end_turn');
    const spawn = done(calls[0]?.toolCallId as string);
    expect(spawn?.status).toBe('failed');
    expect(JSON.stringify(spawn?.content)).toContain('depth limit');
    expect(done(calls.at(-1)?.toolCallId as string)?.rawOutput).toEqual({
      delivered: true,
      started: true,
      state: 'running',
      parent_id: 'fake-parent',
    });
  });

  it('denied spawn: no wait, the denied branch quotes the reason', async () => {
    const { c, sessionId, calls, done } = await run('codex', '#scenario:hub-spawn', { FAKE_HUB_DENY: '1' });
    expect(calls.map((t) => t.title)).toEqual(['Spawn: Verify curve (Gemini)']);
    expect(done(calls[0]?.toolCallId as string)?.rawOutput).toMatchObject({ status: 'denied' });
    const said = c
      .of(sessionId, 'agent_message_chunk')
      .map((u) => (u.content as { text: string }).text)
      .join('');
    expect(said).toContain('The spawn was turned down: Not now, finish the chart first.');
    expect(said).not.toContain('Child session started');
  });

  it('refused spawn (isError) takes the denied branch with the hub text', async () => {
    const { c, sessionId } = await run('codex', '#scenario:hub-deep-child', { FAKE_HUB_DEPTH: '2' });
    const said = c
      .of(sessionId, 'agent_message_chunk')
      .map((u) => (u.content as { text: string }).text)
      .join('');
    expect(said).toContain("Parsing wasn't delegated (Refused: depth limit reached");
  });

  it.each([
    ['default', ['Spawn: Verify curve (Gemini)', 'Wait for Verify curve']],
    ['acceptEdits', ['Spawn: Verify curve (Gemini)']],
  ])('claude %s: which hub calls ask', async (modeId, asked) => {
    const c = start('claude');
    await c.initialize();
    const { sessionId } = await c.newSession(cwd(), [fakeHubServer()]);
    await c.peer.request('session/set_mode', { sessionId, modeId });
    await c.prompt(sessionId, '#scenario:hub-spawn');
    expect(c.permissions.map((p) => p.toolCall.title)).toEqual(asked);
  });

  it('no hub server: the call fails visibly', async () => {
    const { calls, done } = await run('codex', '#scenario:hub-read', {}, false);
    expect(done(calls[0]?.toolCallId as string)?.status).toBe('failed');
  });

  it('handoff prompt picks the handoff scenario', () => {
    expect(pickScenario('Continue this work. Use read_session on 1234 for the chat.', 0).scenario.name).toBe(
      'handoff',
    );
    expect(pickScenario('read_session later', 1).scenario.name).toBe('chat');
  });
});

describe('fillArgs', () => {
  it('keeps types for whole placeholders and interpolates inside strings', () => {
    const saved = { a: { n: 3, list: [{ id: 'x' }] } };
    expect(fillArgs({ k: '{{a.n}}', s: 'id={{a.list.0.id}}', z: ['{{a.list.0.id}}'] }, saved)).toEqual({
      k: 3,
      s: 'id=x',
      z: ['x'],
    });
  });
});
