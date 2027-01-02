import type {
  ConnectStatus,
  PairedDevice,
  PendingPairing,
  RemoteProviderInfo,
  RemoteStatus,
} from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { useApiContext } from '../../api/context.ts';
import { useEvent, useRpc } from '../../api/hooks.ts';
import { createLiveStore, createLiveValue, liveFamily, useLiveList, useLiveValue } from '../../api/live.ts';

const OFF: RemoteStatus = { provider: null, state: 'off', connectedDevices: 0 };

// Opening setup from Settings must keep the same provider and failure while the view changes.
export const remoteStatus = createLiveValue({
  method: 'remote.status',
  params: {},
  on: { 'remote.status': (status) => status },
});

export function useRemoteStatus(): RemoteStatus {
  return useLiveValue(remoteStatus).value ?? OFF;
}

// A full list event wins over an older read. Refresh on each opening for the latest last-seen times.
export const pairedDevices = liveFamily<PairedDevice[]>(
  (api) => ({
    initial: [],
    load: () => api.call('devices.list', {}),
    on: { 'devices.changed': (_, devices) => devices },
  }),
  true,
);

export function useDevices() {
  const { conn } = useApiContext();
  const { list, loaded, loading, error, reload } = useLiveList(pairedDevices, conn === 'open' ? '' : null);
  return { list, loading: !loaded || loading, error, reload: () => void reload().catch(() => {}) };
}

/** What's installed (ob-remote). Re-detects on demand ("Check again"). */
export function useProviders(): {
  info: Partial<Record<'tailscale' | 'cloudflare', RemoteProviderInfo>>;
  loading: boolean;
  error: Error | undefined;
  reload: () => void;
} {
  const { data, error, loading, reload } = useRpc('remote.providers', {});
  useEffect(() => {
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [reload]);
  const info: Partial<Record<'tailscale' | 'cloudflare', RemoteProviderInfo>> = {};
  for (const p of data ?? []) info[p.id] = p;
  return { info, error, loading, reload };
}

// A keyed store forgets the words as soon as the panel closes or the desktop disconnects.
export const pendingPairings = createLiveStore<'pairing.list', PendingPairing>({
  method: 'pairing.list',
  params: () => ({}),
  id: (p) => p.pairingId,
  upsertOn: { 'pairing.pending': true },
  removeOn: { 'pairing.resolved': (r) => r.pairingId },
});

export function usePendingPairings(): PendingPairing[] {
  const { conn } = useApiContext();
  return useLiveList(pendingPairings, conn === 'open' ? '' : null).list;
}

export function lastSeen(device: PairedDevice, now: number): string {
  if (device.connected) return 'Connected now';
  const time = Date.parse(device.lastSeenAt ?? '');
  if (!Number.isFinite(time)) return 'Never seen';
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return 'Last seen just now';
  if (minutes < 60) return `Last seen ${minutes} min ago`;
  if (minutes < 1440) return `Last seen ${Math.floor(minutes / 60)} hr ago`;
  const days = Math.floor(minutes / 1440);
  if (days === 1) return 'Last seen yesterday';
  if (days < 14) return `Last seen ${days} days ago`;
  return `Last seen ${Math.floor(days / 7)} weeks ago`;
}

/** The managed relay (desktop only). `data` is null where this computer has no Connect. */
export function useConnect() {
  const rpc = useRpc('connect.status', {});
  // Kept through a reload, so the group does not blink with every change.
  const [data, setData] = useState<ConnectStatus | null>(null);
  useEffect(() => {
    if (rpc.data !== undefined) setData(rpc.data);
  }, [rpc.data]);
  useEvent('devices.changed', rpc.reload);
  useEvent('connect.changed', rpc.reload);
  return { data, error: rpc.error, reload: rpc.reload };
}

/** The subscription, asked again when the user comes back from the payment page. */
export function useConnectPlan() {
  const rpc = useRpc('connect.plan', {});
  const { reload } = rpc;
  useEffect(() => {
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [reload]);
  return rpc;
}
