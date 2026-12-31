export type NativeView = 'chat' | 'terminal';

/** Only user toggles move, never a restored or forced view. */
export function nativeEntrance(requested: NativeView | null, view: NativeView, broken: boolean) {
  if (!requested || requested !== view || broken) return null;
  return view === 'terminal' ? 'translateY(14px)' : 'translateY(-12px)';
}

/** The terminal must remain available when the transcript fails. */
export function nativeLayout(picked: NativeView, desktop: boolean, broken: boolean): NativeView {
  return !desktop ? 'chat' : broken ? 'terminal' : picked;
}
