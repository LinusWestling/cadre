import { type ComponentPropsWithRef, createContext, type ReactNode, useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import { type Origin, useReveal } from './motion.ts';

type PaneProps = ComponentPropsWithRef<'section'> & {
  as?: 'section' | 'aside' | 'div' | 'button';
  type?: 'button';
  [data: `data-${string}`]: unknown;
};

/**
 * A workspace surface: the sheet between the wallpaper and everything a screen shows. It stands still.
 * Fading, clipping or moving it bares the wallpaper, so `panes.css` pins it, whatever a screen animates.
 * Only its width may move. Put motion on what is inside: `PaneContent`.
 */
export function Pane({ as = 'section', className, ...props }: PaneProps) {
  // All render as a plain HTMLElement and take the same attributes.
  const Tag = as as 'section';
  return <Tag {...props} className={className ? `panel pane ${className}` : 'panel pane'} />;
}

/** A row or stack of panes, pinned for the same reason: an ancestor that fades takes its panes with it. */
export function Panes({
  className,
  ...props
}: ComponentPropsWithRef<'div'> & { [data: `data-${string}`]: unknown }) {
  return <div {...props} className={className ? `panes ${className}` : 'panes'} />;
}

const SiblingHost = createContext<HTMLDivElement | null>(null);

/** Keep this above the view switch. Only its children are keyed by session or document.
 * A view can add a rail or an overlay outside the glass without owning the surface itself. */
export function WorkspacePane({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <SiblingHost value={host}>
      <Pane className="workspace-pane grow rel">{children}</Pane>
      <Panes className="pane-siblings" ref={setHost} />
    </SiblingHost>
  );
}

export function PaneSibling({ children }: { children: ReactNode }) {
  const host = useContext(SiblingHost);
  return host && createPortal(children, host);
}

/**
 * What a pane shows now, filling it. The pane stays mounted while its content is replaced.
 * With `origin` (what the pointer opened it from) the content unfolds from there, over the standing pane.
 */
export function PaneContent({
  origin,
  duration,
  className,
  children,
  ...props
}: Omit<ComponentPropsWithRef<'div'>, 'ref'> & {
  origin?: Origin | null | undefined;
  duration?: number;
  children: ReactNode;
  [data: `data-${string}`]: unknown;
}) {
  const reveal = useReveal(origin, duration);
  return (
    <div {...props} ref={reveal} className={className ? `pane-content ${className}` : 'pane-content'}>
      {children}
    </div>
  );
}
