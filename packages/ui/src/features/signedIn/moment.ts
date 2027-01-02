import type { Box, Film, Given, Places } from './film.ts';

/**
 * Plays the film over the app once, and protects the app from it. The sign-in is saved by then and nothing waits for
 * this. It ends by itself, with any key, press or wheel, which do nothing else, when the window is hidden, with the first
 * thing that goes wrong, and after `LONGEST` in any case. What is left of the input that ended it is kept from the app as
 * long as it goes on, and not longer. The film gets places and fixed words, no element of the app.
 */

/** The film takes 1.2 seconds. Without any more of the input that ended it, that is over by then too. */
const LONGEST = 3000;
/** Somebody whose system kept the window back opens it. Later than this, they come for something else. */
const PATIENCE = 60_000;
/** A wheel or a trackpad still rolls on after the film. This long without a turn, and it has stopped. */
const STILL = 120;

const $ = (what: string) =>
  [...document.querySelectorAll<HTMLElement>(what)].find((one) => one.getClientRects().length > 0);
function box(one: Element | Range | undefined): Box | undefined {
  if (!one) return undefined;
  const { x, y, width, height } = one.getBoundingClientRect();
  const edge = one instanceof Element ? Number.parseFloat(getComputedStyle(one).borderTopLeftRadius) : 0;
  return width && height ? [x, y, width, height, edge || 0] : undefined;
}
const boxes = (...what: string[]) => what.map((one) => box($(one))).filter((one) => one !== undefined);

/** What stands on the screen now, whichever one it is. */
function places(): Places {
  const heading = $('[data-section=account] .settings-hd h2');
  const line = heading && document.createRange();
  line?.selectNodeContents(heading as Node);
  const around = box(line);
  const style = heading && getComputedStyle(heading);
  return {
    frames: [
      boxes('[data-testid=profile-btn]', '[data-testid=account-row]'),
      boxes('[data-testid=settings-nav], [data-testid=session-tree], [data-testid=session-rail]'),
      boxes('[data-testid=settings-page], .workspace-pane'),
    ],
    icon: box($('[data-testid=profile-btn] svg')),
    heading: around &&
      style && {
        box: around,
        words: 'Account',
        font: `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`,
        spacing: style.letterSpacing,
      },
  };
}

/**
 * Who gets the keys before everybody else. A question or a permission on the screen listens on the window too, and the key
 * that ends the film must not answer it. So this listener is there before the app draws anything.
 */
let keys: ((event: KeyboardEvent) => void) | undefined;
if (typeof window !== 'undefined')
  for (const name of ['keydown', 'keyup'] as const)
    window.addEventListener(name, (event) => keys?.(event), true);

const MODIFIERS = ['Shift', 'Meta', 'Control', 'Alt', 'AltGraph', 'Fn', 'CapsLock'];

/** Lays the film over the app and runs it. Returns what ends it. */
function run(make: (given: Given) => Film): () => void {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const over = document.createElement('div');
  over.className = 'signed-in-moment';
  over.setAttribute('aria-hidden', 'true');
  const curtain = document.createElement('div');
  const canvas = document.createElement('canvas');
  over.append(curtain, canvas);

  const playing = new AbortController();
  /** Ends with the input that ended the film. Until then it reaches nothing below. */
  const guarding = new AbortController();
  const on = (to: EventTarget, names: string[], until: AbortController, does: (event: Event) => void) => {
    for (const name of names)
      to.addEventListener(name, does, { capture: true, passive: false, signal: until.signal });
  };
  let rest: ReturnType<typeof setTimeout> | undefined;
  /** Nothing tells for certain that the input is over, so each part of it is given this long for the next. */
  const wait = (time = LONGEST) => {
    clearTimeout(rest);
    rest = setTimeout(free, time);
  };
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  // Keys go into an embedded page and not to this one while it has the focus.
  const embedded = document.activeElement?.matches('iframe') ? (document.activeElement as HTMLElement) : null;

  let [now, before, x, y, frame] = [0, 0, 0, 0, 0];
  let moved = false;
  /** Everything is gone from the screen. `guard`: what has to be kept away from the app a little longer. */
  const end = (guard?: () => void) => {
    if (playing.signal.aborted) return;
    playing.abort();
    keys = undefined;
    clearTimeout(late);
    cancelAnimationFrame(frame);
    over.replaceChildren();
    if (!guard) return free();
    wait();
    on(window, ['blur'], guarding, free);
    on(document, ['visibilitychange'], guarding, free);
    guard();
  };
  const free = () => {
    if (guarding.signal.aborted) return;
    guarding.abort();
    clearTimeout(rest);
    keys = undefined;
    over.remove();
    // Unless somebody chose something else meanwhile. The body has the focus when nothing has.
    const chosen = document.activeElement;
    if (!chosen || chosen === document.body) embedded?.focus({ preventScroll: true });
  };
  const late = setTimeout(() => end(), LONGEST);

  keys = (event) => {
    const { type, key, code, repeat } = event;
    // A key that only changes others is not a press yet, and one held since before belongs to what was before.
    if (type !== 'keydown' || repeat || MODIFIERS.includes(key)) return;
    swallow(event);
    end(() => {
      // Held, it goes on. Everything else already works again.
      over.remove();
      keys = (next) => {
        if (next.code !== code) return;
        // Without its keyup, as macOS does it beside ⌘, this is a new press and not ours.
        if (next.type === 'keyup' || next.repeat) swallow(next);
        if (next.repeat) wait();
        else free();
      };
    });
  };
  on(window, ['pointerdown'], playing, (event) => {
    swallow(event);
    // The click of this press is still to come.
    end(() => {
      on(window, ['mousedown', 'mouseup', 'click', 'auxclick', 'contextmenu', 'dblclick'], guarding, swallow);
      on(window, ['pointerup', 'pointercancel'], guarding, (up) => {
        swallow(up);
        wait(0);
      });
    });
  });
  on(window, ['wheel'], playing, (event) => {
    swallow(event);
    end(() => {
      wait(STILL);
      on(window, ['wheel'], guarding, (next) => {
        swallow(next);
        wait(STILL);
      });
    });
  });
  on(window, ['pointermove'], playing, (event) => {
    const { clientX, clientY } = event as PointerEvent;
    x = (clientX / innerWidth) * 2 - 1;
    y = (clientY / innerHeight) * 2 - 1;
  });
  on(window, ['resize'], playing, () => {
    moved = true;
  });
  on(document, ['visibilitychange'], playing, () => end());

  try {
    document.body.append(over);
    embedded?.blur();
    const { at, fit } = make({ curtain, canvas, places, calm });
    const tick = (time: number) => {
      try {
        // A picture that took long does not make the film jump.
        const step = before ? Math.min(time - before, 48) : 0;
        before = time;
        now += step;
        if (moved) fit();
        moved = false;
        if (at(now, step, x, y)) frame = requestAnimationFrame(tick);
        else end();
      } catch {
        end();
      }
    };
    frame = requestAnimationFrame(tick);
  } catch {
    end();
  }
  return () => {
    end();
    free();
  };
}

/** Waits until somebody can see the window, and plays. Returns what ends it, also before it began. */
export function playMoment(load = () => import('./film.ts')): () => void {
  let stop = () => waiting.abort();
  const waiting = new AbortController();
  const { signal } = waiting;
  const seen = new Promise<void>((resolve) => {
    const look = () => {
      if (!document.hidden) resolve();
    };
    document.addEventListener('visibilitychange', look, { signal });
    look();
  });
  const tired = setTimeout(() => waiting.abort(), PATIENCE);
  Promise.all([load(), seen]).then(
    ([{ film }]) => {
      clearTimeout(tired);
      if (signal.aborted) return;
      waiting.abort();
      stop = run(film);
    },
    () => {
      clearTimeout(tired);
      waiting.abort();
    },
  );
  return () => {
    clearTimeout(tired);
    stop();
  };
}
