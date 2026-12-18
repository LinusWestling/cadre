import { DEFAULT_PROMPTS, STARTER_TOUR } from '@aieditor/shared';
import { expect, it } from 'vitest';
import { registerHub } from '../src/modules/hub/index.ts';
import { promptGuidance } from '../src/modules/sessions/guidance.ts';
import { LiveSessionRegistry } from '../src/modules/sessions/live.ts';
import { createWorktreeService } from '../src/modules/worktrees/index.ts';
import { testContext } from './support/context.ts';
import { eventually } from './support/eventually.ts';
import { fakeBackend } from './support/fakeBackend.ts';

it('recognizes explicit commands and keeps optional prompts independent', () => {
  const p = DEFAULT_PROMPTS;
  for (const text of ['/task', '/task add evidence', 'build it /task'])
    expect(promptGuidance(text, p, true, false, false)).toContain(p.taskCommand.text);
  for (const text of ['read /task/log', 'explain `/task`', '/clear', STARTER_TOUR])
    expect(promptGuidance(text, p, false, false, false)).toBe('');
  expect(promptGuidance(STARTER_TOUR, p, true, true, false)).toBe('');
  expect(
    promptGuidance('build', { ...p, modelFit: { enabled: false, text: 'OMITTED CHECK' } }, true, false, true),
  ).toContain(p.taskOffer.text);
  expect(
    promptGuidance(
      'build',
      { ...p, taskOffer: { enabled: false, text: 'OMITTED CHECK' } },
      true,
      false,
      true,
    ),
  ).not.toContain('OMITTED CHECK');
  expect(promptGuidance('build', p, false, true, false)).toContain(p.taskProgress.text);
});

it('guides both first send paths once, merges progress, rejects stale or unauthorized removal', async () => {
  const { ctx, bus, dataDir, settings, router } = await testContext();
  const reg = new LiveSessionRegistry({ dataDir, bus, settings, log: ctx.log, env: () => ({}) });
  await reg.load();
  const fake = fakeBackend();
  reg.registerBackend(fake.backend);
  ctx.sessions = reg;
  const hub = registerHub(router, ctx, { worktrees: createWorktreeService(ctx) });
  hub.setPort(4920);
  const req = { repoId: 'r', cwd: dataDir, provider: 'codex', backend: 'codex-acp' } as const;
  try {
    const a = await reg.create({ ...req, prompt: 'Build search' });
    await eventually(() => fake.lives[0]?.prompts.length);
    expect(fake.lives[0]?.prompts[0]?.text).toContain(DEFAULT_PROMPTS.modelFit.text);
    expect(reg.items(a.id)[0]).toMatchObject({ text: 'Build search' });
    await reg.prompt(a.id, 'Continue', 'desktop');
    expect(fake.lives[0]?.prompts[1]?.text).toBe('Continue');
    await settings.patch({ prompts: { modelFit: { enabled: true, text: 'Compare alternatives once.' } } });
    const b = await reg.create(req);
    await reg.prompt(b.id, 'Add filters /task', 'device');
    await eventually(() => fake.lives[1]?.prompts.length);
    expect(fake.lives[1]?.prompts[0]?.text).toContain(DEFAULT_PROMPTS.taskCommand.text);
    expect(fake.lives[1]?.prompts[0]?.text).toContain('Compare alternatives once.');
    expect((await hub.service.callTool(b.id, 'app_guide', {})).guide).toContain('Compare alternatives once.');
    const edit = {
      revision: 0,
      title: 'Search',
      criteria: [{ text: 'Filter results', met: false, evidence: '' }],
      completed: false,
    };
    const service = hub.service;
    await service.callTool(b.id, 'update_task', edit);
    await expect(service.callTool(a.id, 'update_task', edit)).rejects.toThrow(/changed/);
    await expect(service.callTool(a.id, 'delete_task', { revision: 1 })).rejects.toThrow(/task delete/);
    await reg.prompt(a.id, 'Verify filters', 'device');
    expect(fake.lives[0]?.prompts.at(-1)?.text).toContain(DEFAULT_PROMPTS.taskProgress.text);
    await expect(
      service.callTool(a.id, 'update_task', { ...edit, revision: 1, completed: true }),
    ).rejects.toThrow(/Verify every/);
    await expect(
      service.callTool(a.id, 'update_task', {
        ...edit,
        revision: 1,
        criteria: [{ text: 'Filter results', met: true, evidence: '' }],
      }),
    ).rejects.toThrow(/evidence/);
    await reg.prompt(a.id, '/task delete', 'device');
    await service.callTool(b.id, 'update_task', {
      ...edit,
      revision: 1,
      criteria: [{ text: 'Sort', met: true, evidence: 'tested' }],
    });
    expect((await service.callTool(a.id, 'get_task', {})).task?.criteria).toHaveLength(2);
    await expect(service.callTool(a.id, 'delete_task', { revision: 2 })).rejects.toThrow(/task delete/);
    await reg.prompt(a.id, '/task delete', 'desktop');
    await eventually(() =>
      reg.items(a.id).some((i) => i.kind === 'user' && i.delivery === 'sent' && i.deleteTaskRevision === 2),
    );
    expect(await service.callTool(a.id, 'delete_task', { revision: 2 })).toEqual({ task: null, revision: 3 });
  } finally {
    hub.service.dispose();
    await reg.stopAll();
  }
});
