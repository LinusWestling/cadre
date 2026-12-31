import type { Automation, Connector } from '@aieditor/shared';
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon, useEscape } from '../../../design/index.ts';
import { reducedMotion } from '../../../design/motion.ts';
import { IntegrationMark } from '../../../domains/connectors/IntegrationMark.tsx';
import { toolOf } from '../../../domains/connectors/tools.ts';
import type { Horizon, HorizonFrame } from './horizon.ts';
import { easeInOut, easeOut, lerp, OPENING_S, seg } from './horizonTime.ts';
import { clock, displayTime } from './model.ts';

const place = (el: HTMLElement | null, opacity: number, top: number, left?: number) => {
  if (!el) return;
  el.style.opacity = String(opacity);
  // Nothing that cannot be seen can be focused or pressed.
  el.style.visibility = opacity > 0.05 ? 'visible' : 'hidden';
  el.style.top = `${top}px`;
  if (left !== undefined) el.style.left = `${left}px`;
};

/**
 * After the first automation: its prompt becomes the orb, the orb crosses the days until the first run, and in
 * that dawn the integration, the agent and the repository meet. It is already saved when this starts, so it can
 * be skipped at any moment. In a chat (`small`) it plays inside the card and closes by itself.
 */
export function Opening({
  horizon,
  job,
  repo,
  connectors,
  editor,
  box,
  small = false,
  onDone,
}: {
  horizon: Horizon;
  job: Automation;
  repo: string;
  connectors: readonly Connector[] | undefined;
  /** What fades away under it. */
  editor: RefObject<HTMLElement | null>;
  /** Whose text gathers into the orb. */
  box: RefObject<HTMLElement | null>;
  small?: boolean;
  onDone: (title: DOMRect | undefined, run: boolean) => void;
}) {
  const time = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLDivElement>(null);
  const from = useRef<HTMLDivElement>(null);
  const to = useRef<HTMLDivElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const skip = useRef<HTMLButtonElement>(null);
  const done = useRef<HTMLButtonElement>(null);
  const [rested, setRested] = useState(false);
  const [started] = useState(Date.now);
  const next = displayTime(job.nextAt, started);

  useLayoutEffect(() => {
    const host = editor.current;
    const frame = (p: number, f: HorizonFrame) => {
      const leaving = seg(p, 0, 0.55);
      if (host) {
        host.style.opacity = String(1 - leaving);
        host.style.transform = `scale(${1 - 0.05 * leaving})`;
        host.style.visibility = leaving < 1 ? '' : 'hidden';
      }
      const type = Math.min(68, f.width * 0.075);
      const under = small ? f.height * 0.62 : f.y + 92;
      if (time.current) time.current.textContent = p >= 3.5 ? next : `${day(f.at)} ${clock(f.at)}`;
      place(
        time.current,
        seg(p, 0.7, 1.2),
        lerp(f.height * (small ? 0.68 : 0.62), under, easeInOut(seg(p, 3.4, 4.2))),
      );
      place(title.current, seg(p, 4.1, 4.6), under + (small ? 32 : type + 14));
      const out = easeOut(seg(p, 4, 4.6));
      const ends = [
        [from, -1],
        [to, 1],
      ] as const;
      for (const [end, side] of ends)
        place(end.current, out, f.y - (small ? 16 : 23), f.x + side * lerp(f.reach * 0.7, f.reach, out));
      place(actions.current, seg(p, 4.7, 5.2), under + type + 62);
      place(skip.current, p < 0.05 ? 0 : seg(p, 0.3, 0.6) * (1 - seg(p, 4.6, 4.8)), 14);
    };
    const canvas = box.current?.closest('.auto-scene')?.getBoundingClientRect();
    const words = box.current?.getBoundingClientRect();
    horizon.from =
      canvas && words
        ? {
            x: words.x - canvas.x,
            y: words.y - canvas.y,
            width: words.width,
            height: words.height,
          }
        : undefined;
    horizon.tool = !!job.integration;
    horizon.aim(Date.now(), job.nextAt, 0);
    horizon.onFrame = frame;
    if (reducedMotion()) {
      horizon.seek(OPENING_S);
      setRested(true);
    } else {
      horizon.seek(0);
      horizon.play(small ? 1.5 : 1, () => setRested(true));
    }
    return () => {
      horizon.onFrame = undefined;
      horizon.stop();
    };
  }, [horizon, job, next, editor, box, small]);

  const finish = (run: boolean) => onDone(title.current?.getBoundingClientRect(), run);
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef(finish);
  useEffect(() => {
    latest.current = finish;
  });
  useEffect(() => {
    // The editor behind it takes no focus any more. Not on Skip: a held Enter would press it.
    if (!rested) return small ? undefined : root.current?.focus({ preventScroll: true });
    if (!small) return done.current?.focus({ preventScroll: true });
    const timer = setTimeout(() => latest.current(false), 1400);
    return () => clearTimeout(timer);
  }, [rested, small]);

  const skipAhead = () => {
    if (rested || small) return finish(false);
    horizon.stop();
    horizon.seek(OPENING_S);
    setRested(true);
  };
  useEscape(skipAhead);

  return (
    <div ref={root} tabIndex={-1} className={small ? 'auto-opening small' : 'auto-opening'}>
      <span className="vh" role="status">
        {job.name} created. Next run: {next}.
      </span>
      <div ref={time} className="auto-opening-time" aria-hidden="true" />
      <div ref={title} className="auto-opening-name" aria-hidden="true">
        {job.name}
      </div>
      {job.integration && (
        <div ref={from} className="auto-opening-end" aria-hidden="true">
          <IntegrationMark name={job.integration} connectors={connectors} />
          <span>{toolOf(job.integration, connectors).label}</span>
        </div>
      )}
      <div ref={to} className="auto-opening-end" aria-hidden="true">
        <span className="cn-mark">
          <Icon name="read" />
        </span>
        <span>{repo}</span>
      </div>
      {!small && (
        <>
          <div ref={actions} className="auto-opening-actions">
            <button type="button" className="btn" onClick={() => finish(true)}>
              <Icon name="play" size="s" />
              Run it now
            </button>
            <button ref={done} type="button" className="btn pri" onClick={() => finish(false)}>
              Done
            </button>
          </div>
          <button ref={skip} type="button" className="btn ghost sm auto-opening-skip" onClick={skipAhead}>
            Skip
          </button>
        </>
      )}
    </div>
  );
}

const day = (at: number) => new Date(at).toLocaleDateString('en', { weekday: 'short' });
