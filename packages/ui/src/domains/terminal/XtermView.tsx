import { FitAddon } from '@xterm/addon-fit';
import { Terminal as Xterm } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef } from 'react';
import { useApp } from '../../state/app.tsx';
import { FALLBACK_GRID, type Grid, ptyGrid } from './logic.ts';

/**
 * One live PTY (drawer shell or a Claude native session) rendered with xterm.js. Desktop only:
 * `terminal.*` methods are desktop-access in the daemon (D15), the phone never gets a raw shell.
 * Keystrokes typed here go straight to the PTY: this is the user's own keyboard, the one writer
 * the input gate exempts (ARCHITECTURE §4.3 rule 3).
 */
/** Open overlays that take the keyboard from the terminal. */
const OVERLAY = '.veil, [aria-modal="true"], [role="dialog"], .pop';

export function XtermView({
  terminalId,
  autoFocus,
  alwaysDark,
}: {
  terminalId: string;
  autoFocus?: boolean;
  /**
   * Keep a dark terminal in the light theme too (`.term.dark` in the design system). For Claude
   * native mode: Claude Code draws with its own colours (dark theme by default), unreadable on a
   * light background, and we never touch the user's Claude settings.
   */
  alwaysDark?: boolean;
}) {
  const { api } = useApp();
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const term = new Xterm({
      ...metrics(),
      allowTransparency: true,
      cursorBlink: true,
      theme: xtermTheme(alwaysDark),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);

    // Live output, buffered until the snapshot is painted (the snapshot already holds anything
    // emitted before the daemon answered, because events and the reply share one ordered socket).
    let painted = false;
    const off = api.on('terminal.data', (d) => {
      if (d.terminalId === terminalId && painted) term.write(d.data);
    });
    const offExit = api.on('terminal.exit', (d) => {
      if (d.terminalId === terminalId) term.write('\r\n\x1b[2m[process exited]\x1b[22m\r\n');
    });
    api
      .call('terminal.snapshot', { terminalId })
      .then((s) => {
        term.write(s.data);
        painted = true;
      })
      .catch(() => {
        painted = true;
      });

    // An overlay opened while the terminal had focus (a modal from a shortcut, a popover, a dialog)
    // owns the keyboard: its Esc must never reach the shell or Claude ("Interrupted by user").
    term.attachCustomKeyEventHandler(() => {
      const overlay = [...document.querySelectorAll<HTMLElement>(OVERLAY)]
        .filter((node) => node.getClientRects().length > 0)
        .at(-1);
      if (!overlay || overlay.contains(el)) return true;
      // Hand the keyboard to the overlay, so the next key (Esc to close it) lands there.
      term.blur();
      overlay.querySelector<HTMLElement>('input, textarea, button, [tabindex]')?.focus();
      return false;
    });

    const input = term.onData((data) => {
      api.call('terminal.write', { terminalId, data }).catch(() => {});
    });

    let last = '';
    let timer: ReturnType<typeof setTimeout> | null = null;
    const resize = () => {
      try {
        fit.fit();
      } catch {
        return;
      }
      const key = `${term.cols}x${term.rows}`;
      if (key === last || term.cols < 10 || term.rows < 2) return;
      last = key;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        api.call('terminal.resize', { terminalId, cols: term.cols, rows: term.rows }).catch(() => {});
      }, 60);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    // Layout around the host (rail, usage strip, theme margins) settles after mount: fit again.
    const raf = requestAnimationFrame(resize);
    if (autoFocus) term.focus();

    // Follow the app theme and accent (data-theme and the hue custom property on <html>).
    const mo = new MutationObserver(() => {
      term.options.theme = xtermTheme(alwaysDark);
    });
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-skin', 'data-base', 'data-accent', 'style'],
    });

    return () => {
      cancelAnimationFrame(raf);
      off();
      offExit();
      input.dispose();
      ro.disconnect();
      mo.disconnect();
      if (timer) clearTimeout(timer);
      term.dispose();
    };
  }, [api, terminalId, autoFocus, alwaysDark]);

  return (
    <div
      className={`xterm-host${alwaysDark ? ' xterm-dark' : ''}`}
      data-testid="xterm"
      data-terminal-id={terminalId}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {/* FitAddon measures the parent's height and ignores its padding: keep this box padding-free. */}
      <div ref={host} className="xterm-fit" />
    </div>
  );
}

/** Everything that decides how many cells fit in a box: shared by the view and `measureGrid`. */
const metrics = () => ({
  fontFamily: cssVar('--mono') || 'monospace',
  fontSize: 12.5,
  lineHeight: 1.2,
  scrollback: 5000,
});

/**
 * The grid an `XtermView` will have once it is mounted in `slot`'s place, for opening the PTY at that
 * size (see `ptyGrid`). Measured with a throwaway terminal in a hidden box of the same size, so the font
 * and the fit rules are the view's own. `slot`: the element that fills the space now (the current view's
 * `.xterm-host`, or the placeholder shown before the first shell).
 */
export function measureGrid(slot: Element | null | undefined): Grid {
  if (!slot) return FALLBACK_GRID;
  const box = getComputedStyle(slot);
  const host = document.createElement('div');
  host.className = 'xterm-host xterm-probe';
  host.style.width = box.width;
  host.style.height = box.height;
  const el = document.createElement('div');
  el.className = 'xterm-fit';
  host.append(el);
  document.body.append(host);
  const term = new Xterm(metrics());
  try {
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    // Twice, like the view (on mount, then on the next frame): the cell width is rounded per column count.
    fit.fit();
    return ptyGrid(fit.proposeDimensions());
  } catch {
    return FALLBACK_GRID;
  } finally {
    term.dispose();
    host.remove();
  }
}

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function xtermTheme(alwaysDark = false) {
  const appDark = document.documentElement.dataset.theme !== 'light';
  const dark = appDark || alwaysDark;
  return {
    background: '#00000000',
    // Light app + dark terminal: the design system's `.term.dark` text colour.
    foreground: appDark ? cssVar('--text') || '#e6ebf2' : dark ? '#c6cbe4' : cssVar('--text') || '#171a2b',
    cursor: cssVar('--ac'),
    cursorAccent: cssVar('--ac-ink'),
    selectionBackground: cssVar('--ac-selection'),
    // Readable ANSI colours on both glass themes.
    ...(dark
      ? {}
      : {
          black: '#171a2b',
          white: '#8a8faf',
          brightWhite: '#555b7d',
          yellow: '#a35d00',
          brightYellow: '#c26e00',
          green: '#0f7a4a',
          brightGreen: '#13965b',
          cyan: '#0b6f86',
          brightCyan: '#0e87a3',
        }),
  };
}
