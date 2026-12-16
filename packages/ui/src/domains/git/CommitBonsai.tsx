import { type PointerEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useMedia } from '../../design/hooks/useMedia.ts';
import {
  BONSAI_HEIGHT,
  BONSAI_WIDTH,
  type BonsaiGeometry,
  growBonsai,
  paintBonsai,
  type Season,
  seasonOf,
  weeksOf,
} from './bonsai.ts';
import { useCommitActivity } from './data.ts';
import './bonsai.css';

const commitsOf = (n: number) => `${n} commit${n === 1 ? '' : 's'}`;

/** Repositories whose tree grew already: it does not grow again on every visit. */
const grownRepos = new Set<string>();

function draw(
  canvas: HTMLCanvasElement,
  geometry: BonsaiGeometry,
  season: Season,
  progress: number,
  hover: number | null,
) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const image = context.createImageData(BONSAI_WIDTH, BONSAI_HEIGHT);
  image.data.set(paintBonsai(geometry, { season, progress, hover }));
  context.putImageData(image, 0, 0);
}

export function CommitBonsai({
  repoId,
  head,
  name,
  fallback,
}: {
  repoId: string;
  /** The checked-out commit: another one, another tree. */
  head: string;
  name: string;
  fallback: ReactNode;
}) {
  const activity = useCommitActivity(repoId, head);
  const reducedMotion = useMedia('(prefers-reduced-motion: reduce)');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const progressRef = useRef(1);
  const [hover, setHover] = useState<{ index: number; x: number; y: number } | null>(null);
  const hoverRef = useRef<number | null>(null);
  hoverRef.current = hover?.index ?? null;
  const season = useMemo(() => seasonOf(new Date()), []);
  const weeks = useMemo(
    () => (activity.data ? weeksOf(activity.data.days, new Date()) : []),
    [activity.data],
  );
  const total = weeks.reduce((sum, week) => sum + week.commits, 0);
  const best = weeks.reduce((max, week) => Math.max(max, week.commits), 0);
  const geometry = useMemo(() => (total > 0 ? growBonsai(name, weeks) : null), [name, total, weeks]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !geometry) return;
    if (reducedMotion || grownRepos.has(repoId)) {
      progressRef.current = 1;
      grownRepos.add(repoId);
      draw(canvas, geometry, season, 1, hoverRef.current);
      return;
    }

    grownRepos.add(repoId);
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / 1800);
      const progress = 1 - (1 - t) ** 3;
      progressRef.current = progress;
      draw(canvas, geometry, season, progress, hoverRef.current);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [geometry, reducedMotion, repoId, season]);

  useEffect(() => {
    if (canvasRef.current && geometry) {
      draw(canvasRef.current, geometry, season, progressRef.current, hover?.index ?? null);
    }
  }, [geometry, hover, season]);

  if (!geometry) return <>{fallback}</>;

  const move = (event: PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * BONSAI_WIDTH;
    const y = ((event.clientY - rect.top) / rect.height) * BONSAI_HEIGHT;
    let found: number | null = null;
    for (let index = geometry.pads.length - 1; index >= 0; index -= 1) {
      const leaf = geometry.pads[index]!;
      if (leaf.commits === 0) continue;
      const dx = (x - leaf.x) / (leaf.rx + 3);
      const dy = (y - leaf.y) / (leaf.ry + 3);
      if (dx * dx + dy * dy <= 1) {
        found = index;
        break;
      }
    }
    setHover(found === null ? null : { index: found, x, y });
  };
  const ago = hover ? weeks.length - 1 - (geometry.pads[hover.index]?.week ?? 0) : 0;
  const when = ago === 0 ? 'This week' : ago === 1 ? 'Last week' : `${ago} weeks ago`;

  return (
    <div className="commit-bonsai">
      <div className="commit-bonsai-stage">
        <canvas
          ref={canvasRef}
          width={BONSAI_WIDTH}
          height={BONSAI_HEIGHT}
          role="img"
          aria-label={`Pixel-art bonsai: ${commitsOf(total)} in 52 weeks, ${best} in the best week.`}
          onPointerMove={move}
          onPointerLeave={() => setHover(null)}
        />
        {hover && (
          <div
            className="commit-bonsai-tip"
            role="tooltip"
            style={{ left: `${(hover.x / BONSAI_WIDTH) * 100}%`, top: `${(hover.y / BONSAI_HEIGHT) * 100}%` }}
          >
            {when} · {commitsOf(geometry.pads[hover.index]?.commits ?? 0)}
          </div>
        )}
      </div>
      <div className="commit-bonsai-summary">
        {commitsOf(total)} in 52 weeks · {best} in the best week
      </div>
    </div>
  );
}
