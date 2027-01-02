import type { ConnectInvitation, ConnectStatus, PairedDevice } from '@aieditor/shared';
import { expect, onTestFinished } from 'vitest';
import { type ConnectRoom, registerRemote } from '../../src/modules/remote/index.ts';
import { WsServer } from '../../src/server/ws.ts';
import { type FakeRelay, memoryVault, testPhone } from './connectRelay.ts';
import { TEST_TOKEN, testContext } from './context.ts';
import { eventually } from './eventually.ts';

/** A daemon's remote module and WebSocket server, connected to the fake relay. */
export async function computer(
  relay: FakeRelay,
  vault = memoryVault(),
  dataDir?: string,
  /** The account, which needs Connect. Registered after it, as in the app. */
  account?: (t: Awaited<ReturnType<typeof testContext>>, room: ConnectRoom | null) => void,
) {
  const t = await testContext({ dataDir });
  const { ctx, router, call, events } = t;
  const logged: string[] = [];
  const keep = (...args: unknown[]) => void logged.push(JSON.stringify(args));
  const quiet = { info: keep, warn: keep, error: keep, debug: keep, child: () => quiet };
  ctx.log = quiet as unknown as typeof ctx.log;
  let network: () => void = () => {};
  const server = new WsServer({
    router,
    bus: ctx.bus,
    log: ctx.log,
    auth: ctx.auth,
    desktopToken: TEST_TOKEN,
    appInfo: (role, connect) => ({ role, ...(connect ? { connect } : {}) }) as never,
  });
  const { stop: stopRemote, room } = registerRemote(router, ctx, {
    connect: {
      vault,
      origin: relay.origin,
      pollMs: 25,
      joinedRecheckMs: 100,
      watch: (changed) => {
        network = changed;
        return () => {};
      },
      accept: (socket) => server.connect(socket),
    },
  });
  account?.(t, room);
  const stop = async () => {
    await stopRemote();
    for (const hook of ctx.onStop.splice(0)) await hook();
    server.close();
  };
  onTestFinished(stop);
  const ok = async <T>(method: string, params: object = {}) => {
    const r = await call(method, params);
    if (!r.ok) throw new Error(r.error.message);
    return r.result as T;
  };
  const status = () => ok<ConnectStatus>('connect.status');
  const devices = () => ok<PairedDevice[]>('devices.list');
  return {
    ...t,
    vault,
    room,
    logged,
    server,
    stop,
    ok,
    status,
    devices,
    changeNetwork: () => network(),
    state: (want: Partial<ConnectStatus>) =>
      eventually(
        async () => {
          const s = await status();
          return Object.entries(want).every(([k, v]) => s[k as keyof ConnectStatus] === v) && s;
        },
        { what: JSON.stringify(want), timeoutMs: 8000 },
      ),
    async pair() {
      const { qr } = await ok<ConnectInvitation>('connect.pair');
      const phone = await testPhone(relay, qr);
      expect((await phone.join()).status).toBe(200);
      await phone.dial();
      const shown = await phone.next('pairing');
      const pending = events.findLast((e) => e.topic === 'pairing.pending')?.data as {
        pairingId: string;
        words: string[];
      };
      expect(shown.words).toEqual(pending.words);
      await ok('pairing.confirm', { pairingId: pending.pairingId, accept: true });
      await phone.next('welcome');
      return phone;
    },
  };
}
