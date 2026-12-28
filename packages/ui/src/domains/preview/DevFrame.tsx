import { useLayoutEffect, useRef, useState } from 'react';
import { IconButton } from '../../design/controls.tsx';
import { useDragResize } from '../../design/hooks/useDragResize.ts';
import { frameBounds, widthKey } from './viewport.ts';

export function DevFrame({
  src,
  localUrl,
  frameKey,
  preferred,
  onWidth,
  reload,
}: {
  src: string;
  localUrl: string;
  frameKey: string;
  preferred: number;
  onWidth: (px: number) => void;
  reload: () => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width) setAvailable(Math.floor(entry.contentRect.width));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // The right grip travels half as far as the width of a centered frame.
  const drag = useDragResize({
    initial: preferred / 2,
    measure: (grip) => (grip.parentElement?.offsetWidth ?? preferred) / 2,
    clamp: (half) => frameBounds(available, Math.max(1, Math.round(half * 2))).width / 2,
    onCommit: (half) => onWidth(Math.round(half * 2)),
  });
  const { width, min, max } = frameBounds(available, drag.dragging ? drag.size * 2 : preferred);
  return (
    <div ref={stage} className="pv-dev-stage" data-dragging={drag.dragging || undefined}>
      <div className="pv-device" style={{ width: preferred || drag.dragging ? width : '100%' }}>
        <div className="devframe">
          <div className="devbar">
            <IconButton icon="refresh" label="Reload" size="s" ghost onClick={reload} />
            <div className="in grow pv-dev-url">
              <span className="mono xs t2 ell">{localUrl}</span>
            </div>
            <span className="mono t2 xs">{width} px</span>
          </div>
          <iframe
            key={frameKey}
            title="Dev server preview"
            src={src}
            sandbox="allow-scripts allow-forms allow-same-origin"
            referrerPolicy="no-referrer"
            data-testid="dev-frame"
            className="pv-dev-frame"
          />
        </div>
        {/* Keep the capture target mounted until release, even if a resize removes all travel. */}
        {(max > min || drag.dragging) && (
          <div
            role="slider"
            tabIndex={0}
            aria-label="Resize preview width"
            className="pv-frame-grip"
            aria-valuenow={width}
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuetext={`${width} pixels`}
            title="Drag to resize · Double-click for full width"
            {...drag.handleProps}
            onDoubleClick={() => onWidth(0)}
            onKeyDown={(e) => {
              const next = widthKey(e.key, width, min, max);
              if (next === null) return;
              e.preventDefault();
              onWidth(next);
            }}
          />
        )}
      </div>
    </div>
  );
}
