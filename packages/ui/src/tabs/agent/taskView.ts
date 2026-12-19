/** A save may finish after another chat has taken over the inspector. */
export function taskViewFor(
  id: string | null,
  inspecting: string | null,
  active: { current: string | null },
  inspect: (id: string | null) => void,
) {
  return {
    expanded: !!id && inspecting === id,
    setExpanded(open: boolean) {
      if (id && active.current === id) inspect(open ? id : null);
    },
  };
}

export type NativeView = 'chat' | 'terminal';

/** Only the chat has an inline inspector. The terminal must remain available on transcript failure. */
export function nativeLayout(picked: NativeView, desktop: boolean, broken: boolean, taskOpen: boolean) {
  const view: NativeView = !desktop ? 'chat' : broken ? 'terminal' : picked;
  return { view, taskDialog: view === 'terminal' && taskOpen };
}
