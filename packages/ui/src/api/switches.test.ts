import { expect, it } from 'vitest';
import { createSwitches } from './switches.ts';

interface Item {
  id: string;
  enabled: boolean;
  revision: number;
}

function rig() {
  const writes: { item: Item; enabled: boolean; answer: (ok: boolean) => void }[] = [];
  let shown: ReadonlyMap<string, boolean> = new Map();
  const switches = createSwitches<Item>(
    (item) => item.id,
    (item, enabled) =>
      new Promise((resolve, reject) => {
        writes.push({
          item,
          enabled,
          answer: (ok) =>
            ok ? resolve({ ...item, enabled, revision: item.revision + 1 }) : reject(new Error('Refused')),
        });
      }),
    (wanted) => {
      shown = wanted;
    },
  );
  return { writes, switches, shown: () => shown.get('a') };
}
const item: Item = { id: 'a', enabled: true, revision: 1 };
const tick = () => new Promise((r) => setTimeout(r, 0));

it('shows the change at once and settles rapid taps with one more save on the new revision', async () => {
  const t = rig();
  const done = t.switches.flip(item, false);
  expect(t.shown()).toBe(false);
  void t.switches.flip(item, true);
  void t.switches.flip(item, false);
  void t.switches.flip(item, true);
  expect(t.writes).toHaveLength(1);
  t.writes[0]?.answer(true);
  await tick();
  expect(t.writes[1]).toMatchObject({ enabled: true, item: { revision: 2, enabled: false } });
  t.writes[1]?.answer(true);
  await done;
  expect(t.writes).toHaveLength(2);
  expect(t.shown()).toBeUndefined();
});

it('goes back when the save fails and can be tried again', async () => {
  const t = rig();
  const failed = t.switches.flip(item, false);
  t.writes[0]?.answer(false);
  await expect(failed).rejects.toThrow('Refused');
  expect(t.shown()).toBeUndefined();
  const again = t.switches.flip(item, false);
  expect(t.writes).toHaveLength(2);
  t.writes[1]?.answer(true);
  await again;
});
