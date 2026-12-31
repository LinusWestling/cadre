import { DEFAULT_PROMPTS } from '@aieditor/shared';
import { beforeEach, expect, it, onTestFinished } from 'vitest';
import { eventually } from './support/eventually.ts';
import { active, taskRig } from './support/tasks.ts';

let r: Awaited<ReturnType<typeof taskRig>>;
beforeEach(async () => {
  r = await taskRig();
  const { stop } = r;
  onTestFinished(stop);
});

const offer = { title: 'Offline charts', items: ['Open offline', 'Survive a restart'] };
const suggest = (id: string, over: object = {}) => r.tool(id, 'offer_task', { ...offer, ...over });
/** A chat whose first message has reached the agent. */
async function chat(prompt = 'Build offline charts') {
  const { id } = await r.reg.create({ ...r.req, prompt });
  await eventually(() => r.reg.items(id).some((i) => i.kind === 'user' && i.delivery === 'sent'));
  return id;
}
const edit = { repoId: 'r', title: 'Offline charts', criteria: [], completed: false };

it('shows one suggestion per chat, saves nothing by itself and tells the agent nothing more', async () => {
  const id = await chat();
  expect(r.fake.lives[0]?.prompts[0]?.text).toContain(DEFAULT_PROMPTS.taskOffer.text);
  const before = r.reg.get(id);
  expect(await suggest(id)).toEqual({ shown: true });
  expect(r.reg.get(id)).toMatchObject({
    state: before?.state,
    updatedAt: before?.updatedAt,
    taskOffer: offer,
  });
  expect(r.reg.listTasks().active).toEqual([]);
  expect(await suggest(id, { title: 'Another' })).toEqual({ shown: false });

  await r.reg.dismissTaskOffer(id, r.reg.get(id)?.taskOffer?.id ?? '');
  expect(r.reg.get(id)?.taskOffer).toBeUndefined();
  expect(await suggest(id)).toEqual({ shown: false });
  await r.reg.prompt(id, 'Continue', 'desktop');
  expect(r.fake.lives[0]?.prompts.at(-1)?.text).toBe('Continue');
  expect(await suggest(id)).toEqual({ shown: false });
});

it('keeps a suggestion, and that it was made, over a restart', async () => {
  const [open, dismissed] = [await chat(), await chat()];
  await suggest(open);
  await suggest(dismissed, { title: 'Other' });
  const shown = r.reg.get(open)?.taskOffer;
  await r.reg.dismissTaskOffer(dismissed, r.reg.get(dismissed)?.taskOffer?.id ?? '');
  await r.reg.stopAll();
  const { reg } = await r.restart();
  expect(reg.get(open)?.taskOffer).toEqual(shown);
  expect(reg.offerTask(dismissed, offer)).toBe(false);
  await reg.stopAll();
});

it('brings the card up again when the user asks, once per message', async () => {
  const id = await chat();
  await suggest(id);
  await r.reg.dismissTaskOffer(id, r.reg.get(id)?.taskOffer?.id ?? '');
  await r.reg.prompt(id, 'Make a task of this', 'desktop');
  expect(await suggest(id)).toEqual({ shown: false });
  expect(await suggest(id, { requested: true })).toEqual({ shown: true });
  await r.reg.dismissTaskOffer(id, r.reg.get(id)?.taskOffer?.id ?? '');
  expect(await suggest(id, { requested: true })).toEqual({ shown: false });
});

it('stays quiet for a task the user already has, for sub-sessions and when suggestions are off', async () => {
  const id = await chat();
  const task = await r.reg.saveTask({ ...edit, title: ' offline CHARTS ' });
  expect(await suggest(id)).toEqual({ shown: false });
  await r.reg.saveTask({ ...edit, taskId: task.id, revision: task.revision, completed: true });
  const child = await r.reg.create({ ...r.req, parentId: id, origin: 'hub' });
  expect(await suggest(child.id)).toEqual({ shown: false });
  await r.settings.patch({ prompts: { taskOffer: { ...DEFAULT_PROMPTS.taskOffer, enabled: false } } });
  expect(await suggest(id)).toEqual({ shown: false });
  expect(await suggest(id, { requested: true })).toEqual({ shown: true });
});

it('adds an accepted suggestion once, with the user’s edits', async () => {
  const id = await chat();
  await suggest(id);
  const offerId = r.reg.get(id)?.taskOffer?.id ?? '';
  const accept = {
    ...edit,
    title: 'Charts',
    criteria: [{ text: 'Open offline', met: false, evidence: '' }],
    offer: { sessionId: id, offerId },
  };
  await expect(r.reg.saveTask({ ...accept, repoId: 'other' })).rejects.toThrow();
  const results = await Promise.allSettled([
    r.reg.saveTask(accept),
    r.reg.saveTask(accept),
    r.reg.dismissTaskOffer(id, offerId),
  ]);
  expect(results.map((x) => x.status)).toEqual(['fulfilled', 'rejected', 'rejected']);
  expect(active(r.reg)).toMatchObject([{ title: 'Charts', criteria: accept.criteria, sessionIds: [] }]);
  expect(r.reg.get(id)?.taskOffer).toBeUndefined();
});

it('withdraws the suggestion of an archived chat', async () => {
  const id = await chat();
  await suggest(id);
  const offerId = r.reg.get(id)?.taskOffer?.id ?? '';
  await r.reg.archive(id, true);
  expect(r.reg.get(id)?.taskOffer).toBeUndefined();
  await expect(r.reg.saveTask({ ...edit, offer: { sessionId: id, offerId } })).rejects.toThrow(/no longer/);
  expect(active(r.reg)).toEqual([]);
});

it('gives agents no way to read or change a task', async () => {
  const id = await chat();
  await r.reg.saveTask({ ...edit, title: 'Private plan' });
  for (const name of ['get_task', 'update_task', 'delete_task'])
    await expect(r.tool(id, name, {})).rejects.toThrow();
  const seen = [
    await r.tool(id, 'list_sessions', {}),
    await r.tool(id, 'read_session', { session_id: id }),
    await suggest(id, { title: 'Private plan' }),
    r.fake.lives[0]?.prompts,
  ];
  expect(JSON.stringify(seen)).not.toMatch(/Private plan/);
});
