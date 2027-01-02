import type {
  ConnectStatus,
  EventMap,
  PairedDevice,
  RemoteProviderId,
  RemoteProviderInfo,
  RemoteStatus,
  Settings,
} from '@aieditor/shared';
import type { LiveApi } from '../../api/live.ts';
import { pairStep } from '../../domains/account/subscriptionLogic.ts';

export type PairMethod = 'connect' | RemoteProviderId;

export const providerNames: Record<RemoteProviderId, string> = {
  tailscale: 'Tailscale',
  cloudflare: 'Cloudflare',
};

/** Why Connect cannot take another phone right now. */
export function connectBlocked(connect: ConnectStatus | null): string | undefined {
  if (connect?.state === 'no-storage') return 'Unlock this computer’s password store.';
  if (connect?.state === 'on' && connect.phones >= connect.maxPhones)
    return `Limit of ${connect.maxPhones} phones reached. Remove one to pair another.`;
}

/** Only one provider runs at a time. The one that stops, when phones were paired over it. */
export function switchesFrom(
  status: RemoteStatus,
  to: RemoteProviderId,
  devices: PairedDevice[],
): RemoteProviderId | undefined {
  if (!status.provider || status.provider === to || !devices.some((d) => !d.connect)) return;
  return status.provider;
}

/** What starts the picked provider with nothing more to ask. Undefined: it runs already, or needs setup first. */
export function savedStart(
  provider: RemoteProviderId,
  status: RemoteStatus,
  found: RemoteProviderInfo[],
  saved: Settings['remote'],
): { provider: RemoteProviderId; hostname?: string } | undefined {
  if (status.provider === provider && (status.state === 'on' || status.state === 'starting')) return;
  const info = found.find((p) => p.id === provider);
  if (!info?.ready) return;
  if (provider === 'tailscale') return info.httpsReady ? { provider } : undefined;
  return saved.hostname ? { provider, hostname: saved.hostname } : undefined;
}

export const fmtCode = (c: string) => `${c.slice(0, 4)} ${c.slice(4)}`;
export const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download';
export const TAILSCALE_DNS_URL = 'https://login.tailscale.com/admin/dns';

export function tailscaleSetupCheck(
  info: RemoteProviderInfo | undefined,
  loading: boolean,
  failed: boolean,
): 'checking' | 'error' | 'install' | 'connect' | 'https' | 'ready' {
  if (!info) return loading ? 'checking' : failed ? 'error' : 'install';
  if (!info.installed) return 'install';
  if (!info.ready) return 'connect';
  return info.httpsReady ? 'ready' : 'https';
}

export function tailscaleConsentUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      (url.hostname === 'tailscale.com' || url.hostname.endsWith('.tailscale.com'))
    ) {
      return url.href;
    }
  } catch {
    return undefined;
  }
}

/**
 * Start the picked provider if it can start now. It asks for what is true at this moment, and a failed answer starts
 * nothing. Returns the provider whose phones would lose their way in: ask first, then call again with `confirmed`.
 */
export async function startProvider(
  api: Pick<LiveApi, 'call'>,
  to: RemoteProviderId,
  confirmed: boolean,
): Promise<RemoteProviderId | undefined> {
  const [status, devices, found, settings] = await Promise.all([
    api.call('remote.status', {}),
    api.call('devices.list', {}),
    api.call('remote.providers', {}),
    api.call('settings.get', {}),
  ]);
  const from = confirmed ? undefined : switchesFrom(status, to, devices);
  if (from) return from;
  const params = savedStart(to, status, found, settings.remote);
  if (params) await api.call('remote.enable', params);
}

/**
 * Whether the phone at the word check needs a new QR. One that lost its connection to Connect comes back by itself;
 * over the user's own network its invitation was used up when it answered.
 */
export function pairingLost(relay: boolean, outcome: EventMap['pairing.resolved']['outcome']): boolean {
  return outcome === 'expired' || (outcome === 'cancelled' && !relay);
}

/** So long a press of Select waits for the account service before it goes on as if nothing were sold. */
const ASK_MS = 5000;

/**
 * Whether a phone that is paired over Connect needs the account's subscription. While nothing is sold, nobody is asked and
 * nothing waits. Without an answer pairing goes on: it needs no subscription, and Settings says what is missing.
 */
export async function needsAccount(api: Pick<LiveApi, 'call'>): Promise<boolean> {
  const late = new Promise<null>((resolve) => setTimeout(resolve, ASK_MS, null));
  const asked = (async () => {
    if (!(await api.call('account.subscription', {}))) return null;
    await api.call('account.refresh', {});
    return api.call('connect.plan', {});
  })().catch(() => null);
  return (await Promise.race([asked, late]))?.needs === 'account';
}

/**
 * Makes this computer one of the devices, so that it can show a code. All places can be taken by now: then the list that
 * came back leads to the question which device goes. Fails if it has no place although there is one.
 */
export async function addComputer(api: Pick<LiveApi, 'call'>): Promise<true> {
  const now = await api.call('account.devices.add', {});
  if (pairStep(now, undefined) === 'add') throw new Error('This computer wasn’t added. Try again.');
  return true;
}
