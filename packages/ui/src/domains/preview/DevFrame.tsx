import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { IconButton } from '../../design/controls.tsx';
import { Dot } from '../../design/Dot.tsx';
import { useDragResize } from '../../design/hooks/useDragResize.ts';
import { useNow } from '../../design/hooks/useNow.ts';
import {
  activityLabel,
  type DocumentSignal,
  documentChange,
  initialPage,
  pageLabel,
  type StepNotice,
} from './frameStatus.ts';
import { frameBounds, widthKey } from './viewport.ts';

function takeDocument(target: HTMLIFrameElement & { pendingDocument?: DocumentSignal }) {
  const signal = target.pendingDocument;
  delete target.pendingDocument;
  return signal;
}

export function DevFrame({
  src,
  localUrl,
  onStep,
  captured,
  preferred,
  onWidth,
  reload,
}: {
  src: string;
  localUrl: string;
  onStep: (label: string) => void;
  captured: string | undefined;
  preferred: number;
  onWidth: (px: number) => void;
  reload: () => void;
}) {
  const reportStep = useEffectEvent(onStep);
  const frame = useRef<HTMLIFrameElement>(null);
  const [page, setPage] = useState(() => initialPage(Date.now()));
  const waiting = page.phase === 'connecting' || page.phase === 'loading';
  const now = useNow(500, waiting);
  const seconds = Math.max(0, Math.floor((now - page.since) / 1000));
  const failed = page.phase === 'failed' || page.phase === 'cancelled';
  const [lastCapture, expire] = useState<string>();
  useLayoutEffect(() => {
    if (!captured) return;
    const timer = setTimeout(() => expire(captured), 1200);
    return () => clearTimeout(timer);
  }, [captured]);
  const label =
    page.phase === 'ready' && captured && lastCapture !== captured
      ? 'Screenshot captured'
      : pageLabel(page, seconds);
  const url = localUrl + (page.path === '/' ? '' : page.path);
  useLayoutEffect(() => {
    const target = frame.current;
    if (!target) return;
    const update = (e?: Event) => {
      const signal = takeDocument(target) ?? (e as CustomEvent<DocumentSignal> | undefined)?.detail;
      if (signal) setPage((old) => documentChange(old, signal, Date.now()));
    };
    update();
    const step = (e: Event) => reportStep(activityLabel((e as CustomEvent<StepNotice>).detail));
    target.addEventListener('dev-preview-document', update);
    target.addEventListener('dev-preview-progress', step);
    return () => {
      target.removeEventListener('dev-preview-document', update);
      target.removeEventListener('dev-preview-progress', step);
    };
  }, []);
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
        <div className="devframe rel" aria-busy={waiting}>
          <div className="devbar">
            <IconButton icon="refresh" label="Reload" size="s" ghost onClick={reload} />
            <div className="in grow pv-dev-url">
              <span className="mono xs t2 ell" title={url}>
                {url}
              </span>
            </div>
            <span className="row gap-1h xs t2" role="status">
              <Dot tone={waiting ? 'wait' : failed ? 'err' : page.runtime ? 'warn' : 'ok'} />
              {failed ? 'Not ready' : label}
            </span>
            <span className="mono t3 xs">{width} px</span>
          </div>
          {page.runtime && page.phase === 'ready' && (
            <div className="pv-runtime xs" role="alert">
              Page script failed. Reload or check the server logs.
            </div>
          )}
          {waiting && <div className="pv-progress" aria-hidden="true" />}
          {page.phase !== 'cancelled' && (
            <iframe
              ref={frame}
              data-phase={page.phase}
              onLoad={(e) => {
                const signal = takeDocument(e.currentTarget);
                setPage((old) =>
                  documentChange(
                    signal ? documentChange(old, signal, Date.now()) : old,
                    { phase: 'ready' },
                    Date.now(),
                  ),
                );
              }}
              onError={() => setPage((old) => documentChange(old, { phase: 'failed' }, Date.now()))}
              title="Dev server preview"
              src={src}
              sandbox="allow-scripts allow-forms allow-same-origin"
              referrerPolicy="no-referrer"
              data-testid="dev-frame"
              className="pv-dev-frame"
            />
          )}
          {(failed || (waiting && seconds >= 2)) && (
            <div className="pv-wait col gap-3">
              <Dot tone={failed ? 'err' : 'wait'} />
              <b>{label}</b>
              <span className="xs t2">
                {failed
                  ? 'Check the server or try connecting again.'
                  : page.phase === 'connecting'
                    ? `Waiting for ${localUrl}`
                    : `Server responded · Waiting for the document · ${seconds}s`}
              </span>
              <div className="row gap-2">
                {(failed || seconds >= 10) && (
                  <button type="button" className="btn sm" onClick={reload}>
                    Retry connection
                  </button>
                )}
                {!failed && (
                  <button
                    type="button"
                    className="btn sm ghost"
                    onClick={() => setPage((old) => ({ ...old, phase: 'cancelled' }))}
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          )}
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
