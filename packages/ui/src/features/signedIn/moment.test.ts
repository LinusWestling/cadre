import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The few parts of a browser that the guard needs. */
class Page extends EventTarget {
  hidden = false;
  on = new Set<object>();
  watching = new Set<unknown>();
  override addEventListener(...args: Parameters<EventTarget['addEventListener']>) {
    super.addEventListener(...args);
    this.watching.add(args[1]);
    (args[2] as AddEventListenerOptions)?.signal?.addEventListener('abort', () =>
      this.watching.delete(args[1]),
    );
  }
  activeElement: { matches(what: string): boolean; blur(): void; focus(): void } | null = null;
  body = { append: (one: object) => void this.on.add(one), matches: () => false, blur() {}, focus() {} };
  createElement = () => {
    const one = {
      style: {},
      setAttribute() {},
      append() {},
      replaceChildren: () => void drawn.cleared++,
      remove: () => void this.on.delete(one),
    };
    return one;
  };
}
const drawn = { frames: 0, cleared: 0, calm: false, fits: 0, last: 400, fail: false };
let page: Page;
let win: EventTarget;
let moment: typeof import('./moment.ts');
/** A permission card, a shortcut, a button: everything else that listens. */
let heard: string[];
let reduce = false;

const load = async () =>
  ({
    film: ({ calm }: { calm: boolean }) => {
      drawn.calm = calm;
      return {
        fit: () => void drawn.fits++,
        at: (time: number) => {
          if (drawn.fail && drawn.frames > 2) throw new Error('canvas');
          drawn.frames++;
          return time < drawn.last;
        },
      };
    },
  }) as unknown as typeof import('./film.ts');
const act = (type: string, more: object = {}, to: EventTarget = win) => {
  const event = Object.assign(new Event(type, { cancelable: true }), more);
  to.dispatchEvent(event);
  return event.defaultPrevented;
};
const key = (type: string, code: string, more: object = {}) =>
  act(type, { key: code, code, repeat: false, ...more });
const play = async () => {
  const stop = moment.playMoment(load);
  await vi.advanceTimersByTimeAsync(50);
  return stop;
};
/** An embedded page that has the focus until it is taken away. */
const embedded = () => {
  const blur = vi.fn(() => {
    page.activeElement = page.body;
  });
  const frame = { matches: () => true, blur, focus: vi.fn() };
  page.activeElement = frame;
  return frame;
};
/** How many times the page is listened to for being hidden. */
const watching = () => page.watching.size;
const playing = () => page.on.size > 0 && drawn.cleared === 0;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  Object.assign(drawn, { frames: 0, cleared: 0, fits: 0, last: 400, fail: false });
  reduce = false;
  heard = [];
  page = new Page();
  win = new EventTarget();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', page);
  vi.stubGlobal('matchMedia', () => ({ matches: reduce }));
  let clock = 1000;
  vi.stubGlobal('requestAnimationFrame', (draw: (time: number) => void) =>
    setTimeout(() => {
      clock += 16;
      draw(clock);
    }, 16),
  );
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  moment = await import('./moment.ts');
  // They listen in the same way and were there before the film, as in the app.
  for (const name of ['keydown', 'keyup', 'pointerdown', 'click', 'wheel'])
    win.addEventListener(name, () => void heard.push(name), true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('plays once and leaves nothing behind', async () => {
  await play();
  expect(playing()).toBe(true);
  await vi.advanceTimersByTimeAsync(600);
  expect(page.on.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(key('keydown', 'KeyA')).toBe(false);
  expect(heard).toEqual(['keydown']);
});

it('ends with a key, which reaches nobody, and neither do its repeats and its end', async () => {
  await play();
  expect(key('keydown', 'Enter')).toBe(true);
  expect(page.on.size).toBe(0);
  expect(key('keydown', 'Enter', { repeat: true })).toBe(true);
  expect(key('keyup', 'Enter')).toBe(true);
  expect(heard).toEqual([]);
  key('keydown', 'Enter');
  expect(heard).toEqual(['keydown']);
});

it('lets another key through while the first is held, and a new press of the first', async () => {
  await play();
  key('keydown', 'KeyA');
  key('keydown', 'KeyB');
  key('keydown', 'KeyA');
  expect(heard).toEqual(['keydown', 'keydown']);
});

it('goes on with a lone modifier and with a key that was held before', async () => {
  await play();
  key('keydown', 'Shift');
  key('keydown', 'KeyA', { repeat: true });
  key('keyup', 'KeyA');
  expect(playing()).toBe(true);
});

it('ends with a press, and keeps its click from the app', async () => {
  await play();
  expect(act('pointerdown')).toBe(true);
  expect(drawn.cleared).toBe(1);
  act('pointerup');
  expect(act('click')).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(page.on.size).toBe(0);
  expect(act('click')).toBe(false);
});

it('ends with the wheel, and keeps the rest of the same turn from the app', async () => {
  await play();
  expect(act('wheel')).toBe(true);
  for (let i = 0; i < 5; i++) {
    await vi.advanceTimersByTimeAsync(100);
    expect(act('wheel')).toBe(true);
  }
  await vi.advanceTimersByTimeAsync(130);
  expect(page.on.size).toBe(0);
  expect(act('wheel')).toBe(false);
});

it('ends when the window is hidden, when it goes wrong, when it is told to and after its longest time', async () => {
  await play();
  page.hidden = true;
  act('visibilitychange', {}, page);
  expect(page.on.size).toBe(0);
  page.hidden = false;

  drawn.cleared = 0;
  drawn.frames = 0;
  drawn.fail = true;
  await play();
  await vi.advanceTimersByTimeAsync(100);
  expect(page.on.size).toBe(0);
  drawn.fail = false;

  (await play())();
  expect(page.on.size).toBe(0);

  drawn.last = Number.POSITIVE_INFINITY;
  await play();
  await vi.advanceTimersByTimeAsync(2900);
  expect(page.on.size).toBe(1);
  await vi.advanceTimersByTimeAsync(100);
  expect(page.on.size).toBe(0);
});

describe('what is left of the input that ended it', () => {
  const press = () => act('pointerdown');
  const held = () => key('keydown', 'Enter');
  const ends: [string, () => void][] = [
    ['the window is hidden', () => act('visibilitychange', {}, page)],
    ['the window loses the focus', () => act('blur')],
  ];
  it.each(ends)('is not waited for once %s', async (_, end) => {
    for (const start of [press, held, () => act('wheel')]) {
      await play();
      start();
      end();
      expect(page.on.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(watching()).toBe(0);
      expect(act('click')).toBe(false);
      expect(key('keyup', 'Enter')).toBe(false);
    }
  });

  it('is not waited for when the film is told to end', async () => {
    const stop = await play();
    press();
    stop();
    expect(page.on.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(act('click')).toBe(false);
  });

  it('is waited for three seconds, and a held key as long as it goes on', async () => {
    await play();
    press();
    await vi.advanceTimersByTimeAsync(2999);
    expect(act('click')).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(page.on.size).toBe(0);
    expect(act('click')).toBe(false);

    await play();
    held();
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      expect(key('keydown', 'Enter', { repeat: true })).toBe(true);
    }
    await vi.advanceTimersByTimeAsync(3000);
    expect(key('keydown', 'Enter', { repeat: true })).toBe(false);
    expect(watching()).toBe(0);
  });
});

it('waits for a hidden window, but not for ever', async () => {
  page.hidden = true;
  await play();
  expect(page.on.size).toBe(0);
  await vi.advanceTimersByTimeAsync(30_000);
  page.hidden = false;
  act('visibilitychange', {}, page);
  await vi.advanceTimersByTimeAsync(20);
  expect(page.on.size).toBe(1);
  await vi.advanceTimersByTimeAsync(1000);

  page.hidden = true;
  await play();
  await vi.advanceTimersByTimeAsync(60_000);
  page.hidden = false;
  act('visibilitychange', {}, page);
  await vi.advanceTimersByTimeAsync(20);
  expect(page.on.size).toBe(0);
});

it('does not play when its file does not come, or when it was ended before', async () => {
  moment.playMoment(() => Promise.reject(new Error('gone')));
  moment.playMoment(load)();
  await vi.advanceTimersByTimeAsync(100);
  expect(page.on.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(watching()).toBe(0);
});

it('is calm with reduced motion, follows the size, and gives an embedded page its keys back', async () => {
  reduce = true;
  const frame = embedded();
  await play();
  expect(drawn.calm).toBe(true);
  expect(frame.blur).toHaveBeenCalledOnce();
  act('resize');
  act('resize');
  await vi.advanceTimersByTimeAsync(600);
  expect(drawn.fits).toBe(1);
  expect(frame.focus).toHaveBeenCalledOnce();
});

it('leaves the focus where somebody put it after the film was dismissed', async () => {
  const frame = embedded();
  const field = { matches: () => false, blur: vi.fn(), focus: vi.fn() };
  await play();
  key('keydown', 'Escape');
  page.activeElement = field;
  key('keyup', 'Escape');
  expect(watching()).toBe(0);
  expect(frame.focus).not.toHaveBeenCalled();
});
