/* The app toast (shown by the shell, raised with `useApp().toast`): what one is, and when it goes away. */

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  text: string;
  level: 'info' | 'error';
  action?: ToastAction;
}

/**
 * How long a toast stays. Long messages (a git error with advice) need longer than one glance; errors, and a
 * toast with something to press, stay a bit longer than news.
 */
export const toastMs = (t: Toast): number =>
  Math.min(15000, Math.max(t.level === 'error' ? 7000 : t.action ? 9000 : 4500, t.text.length * 60));

/**
 * The toast on screen once `shown`'s time is up. Only that very toast goes: a newer one stays for its own
 * time, also when it has the same text (two answers from the same agent, each with its own "Open chat").
 */
export const afterExpiry = (current: Toast | null, shown: Toast): Toast | null =>
  current === shown ? null : current;
