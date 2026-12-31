import type {
  ConnectStatus,
  PairedDevice,
  PendingPairing,
  RemoteProviderInfo,
  RemoteStatus,
} from '@aieditor/shared';
import { useEffect, useState } from 'react';
import { useEvent, useRpc } from '../../api/hooks.ts';

const OFF: RemoteStatus = { provider: null, state: 'off', connectedDevices: 0 };

/** Live `remote.status` (pill, settings, onboarding). */
export function useRemoteStatus(): RemoteStatus {
  const rpc = useRpc('remote.status', {});
  const [s, setS] = useState<RemoteStatus>(OFF);
  useEffect(() => {
    if (rpc.data) setS(rpc.data);
  }, [rpc.data]);
  useEvent('remote.status', setS);
  return s;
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

/** Phones waiting for the word check on this computer. */
export function usePendingPairings(): PendingPairing[] {
  const [list, setList] = useState<PendingPairing[]>([]);
  useEvent('pairing.pending', (p) =>
    setList((cur) => [...cur.filter((x) => x.pairingId !== p.pairingId), p]),
  );
  useEvent('pairing.resolved', (r) => setList((cur) => cur.filter((x) => x.pairingId !== r.pairingId)));
  return list;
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
