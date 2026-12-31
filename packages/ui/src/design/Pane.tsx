import type { ComponentPropsWithRef, ReactNode } from 'react';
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
