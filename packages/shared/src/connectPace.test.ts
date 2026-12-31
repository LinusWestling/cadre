import { expect, it } from 'vitest';
import { ConnectPacer } from './connectPace.ts';

const MB = 1024 * 1024;

function manual() {
  let now = 1000;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
    skip: (ms: number) => {
      now += ms;
    },
  };
}

it('allows the burst, then keeps to 3 MiB a second', async () => {
  const clock = manual();
  const pacer = new ConnectPacer(clock);
  const start = clock.now();
  const send = async (total: number) => {
    for (let sent = 0; sent < total; sent += 65536) {
      await pacer.ready(65536);
      pacer.charge(65536);
    }
  };
  await send(4 * MB);
  expect(clock.now()).toBe(start);
  await send(9 * MB);
  expect(clock.now() - start).toBeGreaterThanOrEqual(2990);
  expect(clock.now() - start).toBeLessThan(3200);
});

it('keeps small messages to 256 a second and never saves up more than the burst', async () => {
  const clock = manual();
  const pacer = new ConnectPacer(clock);
  clock.skip(60_000);
  const start = clock.now();
  for (let i = 0; i < 512; i++) {
    await pacer.ready(100);
    pacer.charge(100);
  }
  expect(clock.now() - start).toBeGreaterThanOrEqual(990);
});

it('ignores a clock that runs backwards', () => {
  let now = 5000;
  const pacer = new ConnectPacer({ now: () => now, sleep: async () => {} });
  pacer.charge(4 * MB);
  now = 0;
  expect(pacer.delay(65536)).toBeGreaterThan(0);
});
