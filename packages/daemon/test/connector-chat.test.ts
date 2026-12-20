import { DESKTOP_ONLY_TOPICS } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { registerConnectors } from '../src/modules/connectors/index.ts';
import { registerHub } from '../src/modules/hub/index.ts';
import { createWorktreeService } from '../src/modules/worktrees/index.ts';
import { device, testContext } from './support/context.ts';

it('stages an MCP server for desktop review in the caller chat, with no side effects until approval', async () => {
  const { ctx, router, sessions, dataDir, call, events } = await testContext();
  const connectors = registerConnectors(router, ctx);
  const { service } = registerHub(router, ctx, {
    worktrees: createWorktreeService(ctx),
    proposeConnector: connectors.propose,
  });
  try {
    const { id: sessionId } = await sessions.create({
      repoId: 'repo',
      cwd: dataDir,
      provider: 'codex',
      mode: 'yolo',
    });
    const draft = {
      name: 'docs',
      transport: 'http',
      url: 'https://example.org/mcp',
      keys: ['Authorization'],
    };
    const add = (input: unknown) => service.callTool(sessionId, 'add_connector', input);
    await expect(add({ ...draft, headers: { Authorization: 'secret' } })).rejects.toThrow();
    await expect(add({ ...draft, url: 'bad' })).rejects.toThrow();
    await expect(add({ ...draft, url: 'https://user:pass@example.org' })).rejects.toThrow();
    await expect(add({ ...draft, command: 'node' })).rejects.toThrow();
    await expect(
      add({ name: 'setup', transport: 'stdio', command: 'npm', args: ['install', 'pkg'] }),
    ).rejects.toThrow();
    const { request_id: id, status } = await add(draft);
    expect(status).toBe('pending_desktop_review');
    expect(await connectors.list()).toEqual([]);
    expect(DESKTOP_ONLY_TOPICS.has('connectors.proposals')).toBe(true);
    expect(await call('connectors.proposals', {})).toMatchObject({ result: [{ ...draft, id, sessionId }] });
    expect((await call('connectors.proposals', {}, device)).ok).toBe(false);
    expect((await call('connectors.respond', { id }, device)).ok).toBe(false);
    await expect(add(draft)).rejects.toThrow();
    const connector = {
      name: draft.name,
      url: draft.url,
      transport: 'http',
      enabled: true,
      headers: { Authorization: 'secret' },
    };
    expect((await call('connectors.respond', { id, connector: { ...connector, url: 'bad' } })).ok).toBe(
      false,
    );
    expect(await call('connectors.proposals', {})).toMatchObject({ result: [{ id }] });
    expect((await call('connectors.respond', { id, connector })).ok).toBe(true);
    expect(await connectors.list()).toMatchObject([{ name: 'docs', headers: ['Authorization'] }]);
    expect(JSON.stringify(events)).not.toContain('secret');
    await expect(add(draft)).rejects.toThrow();
    const next = await add({ name: 'local', transport: 'stdio', command: 'npx', args: ['server'] });
    expect((await call('connectors.respond', { id })).ok).toBe(false);
    expect((await call('connectors.respond', { id: next.request_id })).ok).toBe(true);
    expect(await call('connectors.proposals', {})).toMatchObject({ result: [] });
    expect(await connectors.list()).toHaveLength(1);
  } finally {
    await service.dispose();
  }
});
