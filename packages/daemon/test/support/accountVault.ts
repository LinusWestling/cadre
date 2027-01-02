import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Sealer } from '../../src/modules/remote/index.ts';

/** A place to stop. `reached` tells the test that the work is there, `go` lets it on. */
export function gate() {
  let go = () => {};
  let arrive = () => {};
  const held = new Promise<void>((resolve) => {
    go = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  return {
    reached,
    go: () => go(),
    pass() {
      arrive();
      return held;
    },
  };
}
export type Gate = ReturnType<typeof gate>;

/** Protected storage whose sealed text really hides what is in it. */
export function fakeVault(key = randomBytes(32)) {
  const vault = {
    locked: false,
    /** Stops before it checks, seals or opens, like a system that asks the person for a password. */
    checking: undefined as Gate | undefined,
    sealing: undefined as Gate | undefined,
    opening: undefined as Gate | undefined,
    opened: 0,
    async seal(value: string) {
      await (value === '"check"' ? vault.checking : vault.sealing)?.pass();
      if (vault.locked) throw new Error('Protected storage is unavailable');
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, cipher.update(value), cipher.final(), cipher.getAuthTag()]).toString(
        'base64',
      );
    },
    async open(sealed: string) {
      vault.opened++;
      await vault.opening?.pass();
      if (vault.locked) throw new Error('Protected storage is unavailable');
      const data = Buffer.from(sealed, 'base64');
      const plain = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      plain.setAuthTag(data.subarray(-16));
      return Buffer.concat([plain.update(data.subarray(12, -16)), plain.final()]).toString();
    },
  };
  return vault satisfies Sealer;
}
