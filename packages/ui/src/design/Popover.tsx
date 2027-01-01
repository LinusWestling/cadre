import {
  type CSSProperties,
  Fragment,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useEscape } from './hooks/useEscape.ts';
import { Icon } from './Icon.tsx';
import { markPointerOpen, reducedMotion, revealFrames, settle } from './motion.ts';
import { atPoint, belowAnchor, menuHeight, nearAnchor } from './position.ts';

function useMenuEntrance(
  anchor: HTMLElement | null | undefined,
  visible: boolean,
  unfold?: 'open' | 'close',
) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (
      !visible ||
      !el?.animate ||
      !anchor ||
      reducedMotion() ||
      !document.documentElement.hasAttribute('data-pointer')
    )
      return;
    const a = anchor.getBoundingClientRect(),
      b = el.getBoundingClientRect();
    if (unfold) {
      const frames = revealFrames(a, b);
      if (!frames.length) return;
      const anim = el.animate(unfold === 'close' ? frames.reverse() : frames, {
        duration: unfold === 'close' ? 260 : 460,
        easing: settle,
        fill: unfold === 'close' ? 'forwards' : 'none',
      });
      return () => anim.cancel();
    }
    const x = Math.min(b.width, Math.max(0, a.left + a.width / 2 - b.left));
    const y = b.top >= a.top ? 0 : b.height;
    const origin = `${x}px ${y}px`;
    const anim = el.animate(
      [
        { opacity: 0.25, transformOrigin: origin, transform: 'scale(.86,.64)' },
        { opacity: 1, transformOrigin: origin, transform: 'scale(1,1)' },
      ],
      { duration: 245, easing: settle },
    );
    return () => anim.cancel();
  }, [visible, anchor, unfold]);
  return ref;
}

export { usePopover } from './hooks/usePopover.ts';

const appWindow = () => document.querySelector('.win.app') as HTMLElement | null;

/**
 * A `.pop` dropped under its trigger, inside the trigger's positioned wrapper (`.rel`, usually the
 * element holding `usePopover().ref`). The wrapper owns open state and outside-click.
 */
export function Popover({
  align = 'left',
  width,
  maxHeight,
  className,
  testId,
  children,
}: {
  align?: 'left' | 'right';
  width: number;
  maxHeight?: number;
  className?: string;
  testId?: string;
  children: ReactNode;
}) {
  const cls = ['pop inline', align, maxHeight ? 'limited' : '', className].filter(Boolean).join(' ');
  return (
    <div ref={markPointerOpen} className={cls} style={{ width, maxHeight }} data-testid={testId}>
      {children}
    </div>
  );
}

/**
 * A popover rendered in the app window, so side panels (which clip their content) never cut it off: under
 * an anchor button, or at a point (`at`, e.g. where a context menu was opened), kept inside the window.
 * Closes on outside click and Escape.
 */
export function PortalPopover({
  unfold,
  anchor,
  from = anchor,
  at,
  width,
  fit,
  align = 'left',
  onClose,
  onEscape,
  children,
  className,
  testId,
}: {
  unfold?: 'open' | 'close';
  anchor?: HTMLElement | null;
  /** Placed next to this part of the anchor instead (a character in its text). Clicks in the anchor stay inside. */
  from?: HTMLElement | null | undefined;
  at?: { x: number; y: number };
  width: number;
  /**
   * The height it needs. Under an anchor it then opens above when that does not fit below, and scrolls instead
   * of leaving the window.
   */
  fit?: number;
  align?: 'left' | 'right';
  onClose: () => void;
  onEscape?: () => void;
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  const [pos, setPos] = useState<CSSProperties | null>(null);
  const ref = useMenuEntrance(from, !!pos, unfold);
  // At a point the box is placed first and measured after, so its real height keeps it inside the window.
  const [height, setHeight] = useState(0);
  const host = appWindow();
  const x = at?.x;
  const y = at?.y;
  // The window was resized: the place worked out for the old size may now be outside it (a box opened near
  // the bottom of a tall window), so it is worked out again. The same when the anchor grows (a composer being
  // typed in) or is scrolled away from under it.
  const [resized, setResized] = useState(0);
  useEffect(() => {
    if (!host || typeof ResizeObserver === 'undefined') return;
    let seen = false;
    const ro = new ResizeObserver(() => {
      // The first report is the size the box was just placed for.
      if (seen) setResized((n) => n + 1);
      seen = true;
    });
    ro.observe(host);
    if (anchor) ro.observe(anchor);
    const onScroll = (e: Event) => {
      if (from && (e.target as Node).contains(from)) setResized((n) => n + 1);
    };
    document.addEventListener('scroll', onScroll, true);
    return () => {
      ro.disconnect();
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [host, anchor, from]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `resized` places the box again for the window's new size
  useLayoutEffect(() => {
    if (!host) return;
    const h = host.getBoundingClientRect();
    if (x !== undefined && y !== undefined) setPos(atPoint(x, y, h, width, height + 8));
    else if (from) {
      const a = from.getBoundingClientRect();
      setPos(
        fit ? { ...nearAnchor(a, h, width, fit, align), overflowY: 'auto' } : belowAnchor(a, h, width, align),
      );
    }
  }, [from, x, y, host, width, fit, align, height, resized]);
  useLayoutEffect(() => {
    if (at && pos) setHeight(ref.current?.offsetHeight ?? 0);
  });

  useEscape(onEscape ?? onClose);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor?.contains(t)) return;
      onClose();
    };
    document.addEventListener('mousedown', down);
    return () => document.removeEventListener('mousedown', down);
  }, [anchor, onClose, ref]);

  if (!host || !pos) return null;
  return createPortal(
    <div
      ref={ref}
      className={className ? `pop ${className}` : 'pop'}
      style={{ ...pos, width }}
      data-testid={testId}
    >
      {children}
    </div>,
    host,
  );
}

export interface MenuItem {
  label: string;
  /** Secondary text after the label (a path, a shortcut). */
  hint?: string;
  icon?: string;
  run: () => void;
  danger?: boolean;
  disabled?: boolean;
  testid?: string;
  /** A separator line above this item. */
  divider?: boolean;
  /** A small caption above this item, for it and the ones after it. */
  heading?: string;
  /** Drawn instead of `icon`. */
  mark?: ReactNode;
  /** One of a set to choose from: whether it is the current one. */
  checked?: boolean;
}

/**
 * A small action menu in the app window: at a point (context menu) or under an anchor. Focus starts
 * on the first item, arrow keys move, Escape, an outside click or leaving the window closes it, and
 * picking an item closes it before running.
 */
export function Menu({
  items,
  at,
  anchor,
  align = 'left',
  width = 240,
  label,
  onClose,
  testId,
}: {
  items: MenuItem[];
  at?: { x: number; y: number };
  anchor?: HTMLElement | null;
  align?: 'left' | 'right';
  width?: number;
  /** Its name for a screen reader, when the opener does not say it. */
  label?: string;
  onClose: () => void;
  testId?: string;
}) {
  const host = appWindow();
  const ref = useMenuEntrance(anchor, !!host);
  useEscape(onClose);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor?.contains(t)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      const typed = e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey;
      if (!typed && !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
      const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const n = buttons.length;
      if (typed) {
        // A letter goes to the next item that starts with it, round again after the last.
        const starts = (b: HTMLButtonElement) =>
          b.textContent?.trim().toLowerCase().startsWith(e.key.toLowerCase());
        [...buttons.slice(i + 1), ...buttons.slice(0, i + 1)].find(starts)?.focus();
      } else if (e.key === 'Home') buttons[0]?.focus();
      else if (e.key === 'End') buttons[n - 1]?.focus();
      else buttons[(i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n]?.focus();
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    window.addEventListener('blur', onClose);
    const menu = ref.current;
    (
      menu?.querySelector<HTMLButtonElement>('[aria-checked=true]') ??
      menu?.querySelector<HTMLButtonElement>('button:not(:disabled)')
    )?.focus();
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
      window.removeEventListener('blur', onClose);
    };
  }, [anchor, onClose, ref]);
  if (!host) return null;
  const h = host.getBoundingClientRect();
  const height = menuHeight(
    items.length,
    items.filter((it) => it.divider).length,
    items.filter((it) => it.heading).length,
  );
  const pos = anchor
    ? nearAnchor(anchor.getBoundingClientRect(), h, width, height, align)
    : { ...atPoint(at?.x ?? 0, at?.y ?? 0, h, width, height + 8), maxHeight: h.height - 16 };
  return createPortal(
    <div
      ref={ref}
      className="pop"
      style={{ ...pos, width, overflowY: 'auto' }}
      role="menu"
      aria-label={label}
      data-testid={testId}
    >
      {items.map((it) => (
        <Fragment key={it.testid ?? it.label}>
          {it.divider && <hr className="d" />}
          {it.heading && (
            <div className="it-cap" role="presentation">
              {it.heading}
            </div>
          )}
          <button
            type="button"
            {...(it.checked === undefined
              ? { role: 'menuitem' }
              : { role: 'menuitemradio', 'aria-checked': it.checked })}
            className={`it${it.danger ? ' danger' : ''}`}
            disabled={it.disabled}
            data-testid={it.testid}
            onClick={() => {
              onClose();
              it.run();
            }}
          >
            {it.mark ?? (it.icon && <Icon name={it.icon} size="s" />)}
            <span className="ell">{it.label}</span>
            {it.hint && <span className="it-hint ell">{`\u200e${it.hint}\u200e`}</span>}
            {it.checked && <Icon name="check" size="s" />}
          </button>
        </Fragment>
      ))}
    </div>,
    host,
  );
}
