import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { reducedMotion } from '../../../design/motion.ts';
import { Horizon, type HorizonColors, type HorizonOptions } from './horizon.ts';
import { DAY } from './horizonTime.ts';

/** A token as numbers: a canvas mixes colours itself. */
function rgb(host: HTMLElement, token: string, paint: CanvasRenderingContext2D): [number, number, number] {
  const probe = document.createElement('i');
  probe.style.color = `var(${token})`;
  host.append(probe);
  paint.fillStyle = getComputedStyle(probe).color;
  probe.remove();
  paint.clearRect(0, 0, 1, 1);
  paint.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = paint.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

function readColors(page: HTMLElement, scene: HTMLElement): HorizonColors {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const paint = canvas.getContext('2d', { willReadFrequently: true });
  if (!paint) return { line: [0, 0, 0], label: [0, 0, 0], next: [0, 0, 0], glow: [0, 0, 0] };
  return {
    line: rgb(page, '--ac', paint),
    label: rgb(page, '--text-2', paint),
    next: rgb(page, '--warn', paint),
    glow: rgb(scene, '--ac', paint),
  };
}

/** The horizon behind `host`. `scene` carries the dark colours it turns to when it opens. */
export function useHorizon(
  host: RefObject<HTMLElement | null>,
  scene: RefObject<HTMLElement | null>,
  /** `next` is null while the schedule is not one yet: the line stays where it was. */
  { next, ...options }: Omit<HorizonOptions, 'colors' | 'now' | 'next'> & { next: number | null },
) {
  const [horizon, setHorizon] = useState<Horizon>();
  const started = useRef({ ...options, next: next ?? Date.now() + DAY });
  useLayoutEffect(() => {
    const page = host.current;
    const dark = scene.current;
    if (!page || !dark) return;
    const made = new Horizon(page, {
      ...started.current,
      now: Date.now(),
      colors: readColors(page, dark),
    });
    setHorizon(made);
    const recolor = new MutationObserver(() => made.recolor(readColors(page, dark)));
    recolor.observe(document.documentElement, { attributeFilter: ['data-theme', 'data-accent', 'style'] });
    return () => {
      recolor.disconnect();
      made.dispose();
    };
  }, [host, scene]);

  // A new schedule stretches the line to it; time passing only moves it along.
  const aimed = useRef(next);
  useEffect(() => {
    if (!horizon || next === null || aimed.current === next) return;
    aimed.current = next;
    horizon.aim(Date.now(), next, reducedMotion() ? 0 : 520);
  }, [horizon, next]);
  return horizon;
}
