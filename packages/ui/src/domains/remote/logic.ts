/** A subscription can exist while the desktop still blocks delivery. */
export function pushStatus(subscribed: boolean, allowed?: boolean) {
  if (!subscribed) return 'off';
  return allowed ? 'on' : 'pending';
}
export const approvalHint =
  'On your desktop, open Settings → Remote & devices and allow notifications for this phone.';
