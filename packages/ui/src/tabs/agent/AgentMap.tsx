import type { PermissionRequest, SessionSummary } from '@aieditor/shared';
import { memo, useMemo, useState } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { Modal } from '../../design/Modal.tsx';
import type { Origin } from '../../design/motion.ts';
import { agentLabel, statusText, toneOf } from '../../domains/sessions/list.ts';
import './inspect.css';

export function directBranches(sessions: SessionSummary[], lead: string) {
  return sessions.filter((s) => s.parentId === lead && !s.archived);
}

const points = Array.from({ length: 420 }, (_, i) => {
  const h = 1 - (2 * (i + 0.5)) / 420;
  const radius = Math.sqrt(1 - h * h);
  const z = radius * Math.cos(i * 2.39996323);
  return {
    cx: radius * Math.sin(i * 2.39996323) * 81,
    cy: (h * 0.9 + z * 0.435) * 81,
    r: 1.55 + z * 0.76,
    opacity: 0.61 + z * 0.37,
  };
});

const Core = memo(function Core({ live }: { live: boolean }) {
  return (
    <svg viewBox="-110 -110 220 220" className={live ? 'map-core live' : 'map-core'} aria-hidden="true">
      <circle r="99" fill="none" stroke="currentColor" strokeDasharray="1 5" opacity=".55" />
      <g fill="currentColor">
        {points.map((dot) => (
          <circle key={dot.cy} {...dot} />
        ))}
      </g>
    </svg>
  );
});

export function AgentMap({
  parent,
  sessions,
  perms,
  open,
}: {
  parent: SessionSummary;
  sessions: SessionSummary[];
  perms: PermissionRequest[];
  open: (id: string) => void;
}) {
  const [source, setSource] = useState<Origin | null | undefined>();
  const [chosen, pick] = useState('');
  const branches = useMemo(() => directBranches(sessions, parent.id), [sessions, parent.id]);
  const requests = useMemo(
    () => (source === undefined ? null : new Set(perms.map((p) => p.sessionId))),
    [perms, source],
  );
  const waiting = (s: SessionSummary) => requests?.has(s.id) ?? false;
  const selected =
    source === undefined
      ? branches[0]
      : (branches.find((s) => s.id === chosen) ??
        branches.find((s) => toneOf(s, waiting(s)) === 'need') ??
        branches[0]);
  if (!selected) {
    if (source !== undefined) setSource(undefined);
    return null;
  }
  const close = () => setSource(undefined);
  return (
    <>
      <button
        className="btn sm ag-map-trigger"
        type="button"
        aria-label="Agent map"
        title="Agent map"
        onClick={(e) => setSource(e.detail ? e.currentTarget.getBoundingClientRect() : null)}
      >
        <Icon name="hub" />
        <span>{branches.length}</span>
      </button>
      {source !== undefined && (
        <Modal
          origin={source}
          title="Agent map"
          closeButton
          onClose={close}
          width={820}
          className="ag-map-dialog"
          footer={
            <>
              <div className="min0 grow" key={selected.id}>
                <b className="ell">{selected.title}</b>
                <div className="ell sm t2">
                  {selected.recent?.at(-1)?.title ?? statusText(selected, waiting(selected)).text}
                </div>
              </div>
              <button
                type="button"
                className="btn pri"
                onClick={() => {
                  close();
                  open(selected.id);
                }}
              >
                Open transcript <Icon name="cr" />
              </button>
            </>
          }
        >
          <div className="ag-map">
            <div className="map-lead">
              <Core live={branches.some((s) => toneOf(s, waiting(s)) === 'run')} />
              <div className="map-caption">
                <b className="ell">{parent.title}</b>
                <span className="sm t2">{agentLabel(parent)}</span>
              </div>
            </div>
            <div className="map-nodes">
              {branches.map((s, i) => {
                const tone = toneOf(s, waiting(s));
                const y = (branches.length / 2 - i) * 100;
                const route = `M0 ${y} C50 ${y} 50 50 100 50`;
                return (
                  <button
                    type="button"
                    key={s.id}
                    aria-pressed={s === selected}
                    className={`map-node ${tone}`}
                    onClick={() => pick(s.id)}
                  >
                    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                      <path d={route} pathLength="1" />
                      {tone === 'run' && <path className="map-signal" d={route} pathLength="1" />}
                    </svg>
                    <b className="ell">{s.title}</b>
                    <span className="row gap-2 sm">
                      <span className="ell">{statusText(s, waiting(s), parent).text}</span>
                      <span className="sp" />
                      <span className="t2 ell">{s.agentType ?? agentLabel(s)}</span>
                    </span>
                    {s.plan && s.plan.total > 0 ? (
                      <span className="row gap-2 xs">
                        <progress max={s.plan.total} value={s.plan.done} />
                        {s.plan.done}/{s.plan.total} steps
                      </span>
                    ) : (
                      <span className="xs t3 ell">
                        {s.toolCount ?? 0} tool calls · {s.changes?.files ?? 0} files changed
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
