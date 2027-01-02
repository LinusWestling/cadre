import { createHash } from 'node:crypto';
import os from 'node:os';
import { APP_NAME, envVar, type PermissionRequest, releaseName } from '@aieditor/shared';
import { isPackaged } from '../../core/config.ts';
import type { DaemonContext } from '../../core/context.ts';
import { fail } from '../../core/errors.ts';
import type { Router } from '../../core/router.ts';
import type { ConnectSocket } from '../../server/connect.ts';
import { NativeActivityNotifier } from './activity.ts';
import { loadOrCreateRelayKeys, NativePushSender, type RelayFetch } from './apns.ts';
import { CloudflareProvider } from './cloudflare.ts';
import { type ConnectDeps, ConnectService, type RoomPhone } from './connect.ts';

export type { ConnectDeps } from './connect.ts';
export { type ConnectVault, connectVault, type Sealer, type SealerPort, sealer } from './connectVault.ts';

import { Devices, type StoredDevice } from './devices.ts';
import { cloudflareScript, FakeRunner, tailscaleScript } from './fake.ts';
import { PushNotifier } from './notify.ts';
import { type ProcessRunner, realRunner } from './proc.ts';
import { RemoteService } from './service.ts';
import { TailscaleProvider } from './tailscale.ts';

export interface RemoteModuleOptions {
  /** The managed relay. Missing when nothing can protect its keys (a daemon without the desktop app). */
  connect?: ConnectDeps & { accept: (socket: ConnectSocket) => void };
  runner?: ProcessRunner;
  /** Cloudflare Access probe (tests). */
  probe?: ConstructorParameters<typeof CloudflareProvider>[1]['probe'];
  /** Can the parent agent answer this request (hub policy)? Then the user is notified only if it does not. */
  agentMayAnswer?: (request: PermissionRequest) => boolean;
  nativeFetch?: RelayFetch;
}

/** A phone that is paired over Connect. */
export type ConnectPhone = RoomPhone &
  Pick<StoredDevice, 'name' | 'createdAt' | 'lastSeenAt' | 'installation'>;

/** What the subscription of the account needs of Connect. `connect.changed` and `devices.changed` say when to read again. */
export interface ConnectRoom {
  /** Null while Connect is off. */
  read(): Promise<{ object: string; phones: ConnectPhone[] } | null>;
  /** Connect turns phones away until it gets a proof of the account's subscription. */
  needed(): boolean;
  /** The relay's status. 200: it took the proof. 0: nobody knows. */
  entitle(token: string, routes: string[]): Promise<number>;
}

/** Dev/QA only: `<PREFIX>_MOCK_REMOTE=1` fakes both CLIs as installed and ready (see fake.ts). */
export class MockRemoteRefused extends Error {}

export function mockRunner(ctx: DaemonContext, env: NodeJS.ProcessEnv = process.env): ProcessRunner | null {
  if (env[envVar('MOCK_REMOTE')] !== '1') return null;
  // Fake providers report "reachable" without any tunnel: never in a shipped app.
  if (isPackaged(env))
    throw new MockRemoteRefused(`${envVar('MOCK_REMOTE')} is not allowed in a packaged build`);
  ctx.log.warn('remote providers are MOCKED (dev/QA only)');
  const home = os.homedir();
  const ts = tailscaleScript();
  const cf = cloudflareScript(home);
  return new FakeRunner({
    bins: { ...ts.bins, ...cf.bins },
    files: cf.files,
    exec: (c, a) => (c === ts.bins.tailscale ? ts.exec?.(c, a) : cf.exec?.(c, a)),
    onSpawn: (child) => (child.cmd === ts.bins.tailscale ? ts.onSpawn?.(child) : cf.onSpawn?.(child)),
  });
}

/**
 * Remote access providers (tailscale serve in the foreground / cloudflared), QR pairing, device
 * tokens, native push (D2, D7, D17, D118). Owner: W5.
 */
export function registerRemote(
  router: Router,
  ctx: DaemonContext,
  opts: RemoteModuleOptions = {},
): { stop: () => Promise<void>; room: ConnectRoom | null } {
  const log = ctx.log.child('remote');
  const runner = opts.runner ?? mockRunner(ctx) ?? realRunner;
  const mocked = runner !== realRunner && !opts.runner;
  const probe =
    opts.probe ??
    (mocked ? async () => ({ status: 302, location: 'https://team.cloudflareaccess.com/' }) : undefined);
  const service = new RemoteService(ctx, {
    tailscale: new TailscaleProvider(runner),
    cloudflare: new CloudflareProvider(runner, {
      dataDir: ctx.config.dataDir,
      name: releaseName(ctx.config.version),
      probe,
    }),
  });

  let loopbackUrl = 'http://127.0.0.1';
  const devices = new Devices({
    dataDir: ctx.config.dataDir,
    bus: ctx.bus,
    log,
    dropDevice: (id) => ctx.auth.dropDevice(id),
    connectedDeviceIds: () => ctx.auth.connectedDeviceIds(),
    address: () => service.appOrigin ?? loopbackUrl,
  });
  ctx.auth.devices = devices;
  const connect = opts.connect
    ? new ConnectService(opts.connect, {
        devices,
        bus: ctx.bus,
        log: ctx.log.child('connect'),
        accept: opts.connect.accept,
      })
    : undefined;
  const loaded = devices.load();
  // A locked keychain can ask the user first. The list of devices does not wait for that.
  const opened = loaded.then(() => connect?.load());

  let nativeSender: Promise<NativePushSender> | null = null;
  const getNativeSender = () => {
    nativeSender ??= loadOrCreateRelayKeys(ctx.config.dataDir).then(
      (keys) =>
        new NativePushSender({
          keys,
          relayUrl: () => ctx.settings.get().remote.pushRelayUrl,
          ...(opts.nativeFetch ? { fetch: opts.nativeFetch } : {}),
        }),
    );
    const pending = nativeSender;
    void pending.catch(() => {
      if (nativeSender === pending) nativeSender = null;
    });
    return pending;
  };
  const notifier = new PushNotifier({
    bus: ctx.bus,
    log,
    devices,
    sender: getNativeSender,
    repoName: (id) => ctx.repos.recent().find((r) => r.id === id)?.name ?? APP_NAME,
    connectedDeviceIds: (topic) => ctx.auth.connectedDeviceIds(topic),
    sessions: () => ctx.sessions.list(),
    ...(opts.agentMayAnswer ? { agentMayAnswer: opts.agentMayAnswer } : {}),
  });
  const activityNotifier = new NativeActivityNotifier({
    bus: ctx.bus,
    devices,
    sender: getNativeSender,
    connectedDeviceIds: (topic) => ctx.auth.connectedDeviceIds(topic ?? 'session.updated'),
    log,
  });
  ctx.bus.onAny((topic) => {
    if (topic === 'devices.changed') service.devicesChanged();
  });

  ctx.onStart.push(async ({ port, url }) => {
    loopbackUrl = url;
    await loaded;
    activityNotifier.restore(ctx.sessions.list());
    await service.started(port);
  });
  ctx.onStop.push(async () => {
    notifier.dispose();
    activityNotifier.dispose();
    await connect?.close();
    devices.cancel();
    await service.stop();
    await devices.close();
  });

  /* ---------------- remote ---------------- */
  router.register('remote.status', () => service.status());
  router.register('remote.providers', () => service.providers());
  router.register('remote.enable', ({ provider, hostname, accessEmail }) =>
    service.enable(provider, hostname, accessEmail),
  );
  router.register('remote.disable', () => service.disable());

  /* ---------------- pairing + devices ---------------- */
  const managed = async () => {
    await opened;
    return connect ?? fail('unsupported', 'Connect needs the desktop app.');
  };
  router.register('connect.status', async () => {
    await opened;
    return connect?.status() ?? null;
  });
  router.register('connect.turnOn', async () => (await managed()).turnOn());
  router.register('connect.turnOff', async () => (await managed()).turnOff());
  router.register('connect.recover', async ({ code }) => (await managed()).recover(code));
  router.register('connect.recoveryCode', async () => (await managed()).recoveryCode());
  router.register('connect.pair', async () => (await managed()).pairing.pair());
  router.register('connect.retry', async () => (await managed()).retry());
  router.register('connect.plan', async () => (await managed()).plan());
  router.register('connect.checkout', async (choice) => (await managed()).checkout(choice));
  router.register('pairing.start', async ({ typed }) => {
    await loaded;
    return devices.start(typed);
  });
  router.register('pairing.list', () => devices.pendingList());
  router.register('pairing.confirm', async ({ pairingId, accept }) => {
    if (!(await devices.confirm(pairingId, accept))) fail('not_found', 'That pairing is no longer waiting');
    return null;
  });
  router.register('pairing.cancel', (route) => {
    if (route.connect) connect?.pairing.cancel();
    else devices.cancel(false);
    return null;
  });
  router.register('devices.list', async () => {
    await loaded;
    return devices.list();
  });
  router.register('devices.allowNotifications', async ({ deviceId, allowed }) => {
    await loaded;
    await devices.allowNotifications(deviceId, allowed);
    ctx.bus.emit('push.permissionChanged', null);
    return null;
  });
  router.register('devices.setAccess', async ({ deviceId, ...change }) => {
    await loaded;
    await devices.setAccess(deviceId, change, 'desktop');
    return null;
  });
  router.register('devices.access.get', async (_p, caller) => {
    await loaded;
    return devices.access(caller.deviceId);
  });
  router.register('devices.access.set', async ({ access }, caller) => {
    await loaded;
    return devices.setAccess(caller.deviceId ?? fail('forbidden', 'Phones only'), { access }, 'device');
  });
  router.register('devices.identify', async (installation, caller) => {
    await loaded;
    await devices.identify(caller.deviceId ?? fail('forbidden', 'Phones only'), installation);
    return null;
  });
  router.register('devices.revoke', async ({ deviceId }) => {
    const peer = devices.get(deviceId)?.connectPeer;
    try {
      if (!(await devices.revoke(deviceId))) fail('not_found', 'No such device');
    } finally {
      if (peer) connect?.unpaired(peer, false);
    }
    return null;
  });
  router.register('devices.unpairSelf', async (_p, caller) => {
    const id = caller.deviceId ?? fail('bad_request', 'Only a paired device can unpair itself');
    const peer = devices.get(id)?.connectPeer;
    try {
      if (!(await devices.revoke(id))) fail('not_found', 'No such device');
    } finally {
      if (peer) connect?.unpaired(peer, true);
    }
    return null;
  });

  router.register('devices.notificationPreferences.get', async (_p, caller) => {
    const id = caller.deviceId ?? fail('bad_request', 'Notifications are for paired devices');
    await loaded;
    return devices.notificationPreferences(id);
  });
  router.register('devices.notificationPreferences.set', async (preferences, caller) => {
    const id = caller.deviceId ?? fail('bad_request', 'Notifications are for paired devices');
    await loaded;
    return devices.setNotificationPreferences(id, preferences);
  });

  /* ---------------- push ---------------- */
  // The phone proves itself to the relay with App Attest (D120); the daemon holds no relay secret. `registered`
  // lets the phone skip the relay while this token's capability still stands (a 403 from the relay drops it).
  router.register('push.native.registration', async ({ deviceToken }, caller) => {
    const id = caller.deviceId ?? fail('bad_request', 'Native push is for paired devices');
    await loaded;
    const publicKey = (await getNativeSender()).publicKey;
    const registration = devices.get(id)?.nativePush;
    const registered = registration?.deviceToken === deviceToken;
    return {
      relayUrl: ctx.settings.get().remote.pushRelayUrl,
      publicKey,
      registered,
      ...(registered
        ? { keyGeneration: createHash('sha256').update(registration.encryptionKey).digest('base64url') }
        : {}),
    };
  });
  router.register('push.native.register', async (registration, caller) => {
    const id = caller.deviceId ?? fail('bad_request', 'Native push is for paired devices');
    await loaded;
    // Older phones supply an unsigned start token alongside a valid alert registration.
    const { pushToStartToken, ...alert } = registration;
    await devices.setNativePush(id, pushToStartToken?.includes('.') ? registration : alert);
    return null;
  });
  router.register('push.native.summary', async ({ enabled }, caller) => {
    const id = caller.deviceId ?? fail('bad_request', 'Native push is for paired devices');
    await loaded;
    await devices.setSummary(id, enabled);
    return null;
  });
  router.register('push.native.activity', async ({ key, token }, caller) => {
    const id = caller.deviceId ?? fail('bad_request', 'Native push is for paired devices');
    await loaded;
    await devices.setNativeActivity(id, key, token);
    return null;
  });
  router.register('push.status', (_p, caller) => {
    const device = caller.deviceId ? devices.get(caller.deviceId) : undefined;
    return {
      subscribed: !!device?.nativePush,
      allowed: !!device && devices.notificationsAllowed(device.id),
    };
  });

  const room: ConnectRoom | null = connect
    ? {
        async read() {
          await opened;
          const now = connect.room();
          return (
            now && {
              object: now.object,
              phones: now.phones.flatMap(({ route, peer, deviceId }) => {
                const device = devices.get(deviceId);
                if (!device) return [];
                const { name, createdAt, lastSeenAt, installation } = device;
                return [{ route, peer, deviceId, name, createdAt, lastSeenAt, installation }];
              }),
            }
          );
        },
        needed: () => connect.status().needs === 'account',
        entitle: (token, routes) => connect.entitle(token, routes),
      }
    : null;
  return {
    async stop() {
      // Drop direct origins and stop Connect synchronously, before waiting for
      // either store or session shutdown.
      await Promise.all([service.stop(), connect?.close()]);
    },
    room,
  };
}
