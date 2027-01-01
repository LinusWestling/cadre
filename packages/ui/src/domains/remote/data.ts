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
import { createLiveStore, createLiveValue, useLiveList, useLiveValue } from '../../api/live.ts';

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

/** Paired devices (desktop only), live via `devices.changed`. */
export function useDevices(): {
  list: PairedDevice[];
  loading: boolean;
  error: Error | undefined;
  reload: () => void;
} {
  const rpc = useRpc('devices.list', {});
  const [list, setList] = useState<PairedDevice[]>([]);
  useEffect(() => {
    if (rpc.data) setList(rpc.data);
  }, [rpc.data]);
  useEvent('devices.changed', setList);
  return { list, loading: rpc.loading, error: rpc.error, reload: rpc.reload };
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

export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return 'never';
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  const d = Math.floor(s / 86400);
  if (d === 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 14) return `${d} days ago`;
  return `${Math.round(d / 7)} weeks ago`;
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
