import { toastError } from '../../api/action.ts';
import { type ApiClient, PausedError } from '../../api/client.ts';

import { approvalHint, pushStatus } from '../../domains/remote/logic.ts';

/** Web Push on the phone (ph-confirm, ph-profile). iOS: only inside the installed Home Screen app. */

const b64uToBytes = (s: string): Uint8Array<ArrayBuffer> => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
};

export const pushSupported = (): boolean =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export const isStandalone = (): boolean =>
  matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

export async function registerSw(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } catch {
    return null;
  }
}

async function manager(): Promise<PushManager | null> {
  // Declarative Web Push (Safari 18.4+) exposes window.pushManager; elsewhere use the SW's.
  const w = window as Window & { pushManager?: PushManager };
  if (w.pushManager) return w.pushManager;
  const reg = (await navigator.serviceWorker.getRegistration('/')) ?? (await registerSw());
  if (!reg) return null;
  await navigator.serviceWorker.ready;
  return reg.pushManager;
}

/** Must run from a tap (iOS asks for permission only on a user gesture). */
export async function enablePush(api: ApiClient): Promise<'on' | 'pending' | 'denied' | 'unsupported'> {
  if (!pushSupported()) return 'unsupported';
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return 'denied';
  const pm = await manager();
  if (!pm) return 'unsupported';
  const { publicKey } = await api.call('push.vapidKey', {});
  let sub = await pm.getSubscription();
  if (sub) {
    const cur = sub.options.applicationServerKey;
    const same =
      cur &&
      btoa(String.fromCharCode(...new Uint8Array(cur))) ===
        btoa(String.fromCharCode(...b64uToBytes(publicKey)));
    if (!same) {
      await sub.unsubscribe();
      sub = null;
    }
  }
  sub ??= await pm.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(publicKey) });
  const j = sub.toJSON();
  await api.call('push.subscribe', {
    endpoint: sub.endpoint,
    expirationTime: sub.expirationTime ?? null,
    keys: { p256dh: j.keys?.p256dh ?? '', auth: j.keys?.auth ?? '' },
  });
  const { allowed } = await api.call('push.status', {});
  return pushStatus(true, allowed) === 'on' ? 'on' : 'pending';
}

/**
 * ph-confirm's "Allow notifications": false when the app was put away before it was done, so the page stays and the
 * user can tap again.
 */
export async function askForPush(
  enable: () => ReturnType<typeof enablePush>,
  toast: (text: string, level: 'error' | 'info') => void,
): Promise<boolean> {
  try {
    const r = await enable();
    if (r === 'pending') toast(approvalHint, 'info');
    if (r === 'denied') toast('Notifications are off. Turn them on later in your profile.', 'error');
    if (r === 'unsupported') toast('This browser can’t show notifications. Use the installed app.', 'error');
  } catch (e) {
    if (e instanceof PausedError) return false;
    toastError(e, toast);
  }
  return true;
}

export async function disablePush(api: ApiClient): Promise<void> {
  const pm = pushSupported() ? await manager() : null;
  const sub = await pm?.getSubscription();
  await sub?.unsubscribe().catch(() => {});
  await api.call('push.unsubscribe', {});
}

/**
 * On every launch: if the browser still holds a subscription, make sure the daemon has it
 * (subscriptions rotate; the daemon drops ones the push service reported gone).
 */
export async function resyncPush(api: ApiClient): Promise<boolean> {
  if (!pushSupported() || Notification.permission !== 'granted') return false;
  const pm = await manager();
  const sub = await pm?.getSubscription();
  if (!sub) return false;
  const j = sub.toJSON();
  await api.call('push.subscribe', {
    endpoint: sub.endpoint,
    expirationTime: sub.expirationTime ?? null,
    keys: { p256dh: j.keys?.p256dh ?? '', auth: j.keys?.auth ?? '' },
  });
  return true;
}
