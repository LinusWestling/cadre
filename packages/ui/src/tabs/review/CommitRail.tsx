import { type PointerEvent, useRef, useState } from 'react';
import { IconButton, Segmented } from '../../design/controls.tsx';
import type { History } from './useHistory.ts';
import { relTime } from './util.ts';

const scopes = [
  { value: 'branch', label: 'This branch' },
  { value: 'all', label: 'All branches', testid: 'log-all' },
] as const;

export function CommitRail({
  history: h,
  folded,
  toggle,
}: {
  history: History;
  folded: boolean;
  toggle: () => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const [drag, dragTo] = useState<{ side: 'from' | 'to'; oid: string } | null>(null);
  const from = drag?.side === 'from' ? drag.oid : h.pair?.from;
  const to = drag?.side === 'to' ? drag.oid : h.pair?.to;
  const top = h.commits.findIndex((c) => c.oid === from);
  const bottom = h.commits.findIndex((c) => c.oid === to);
  const connected = top >= 0 && bottom >= 0;
  function hit(e: PointerEvent) {
    const row = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-commit]');
    return row && scroll.current?.contains(row) ? row.dataset.commit : null;
  }
  return (
    <>
      <div className="cr-subbar">
        <Segmented
          value={h.all ? 'all' : 'branch'}
          options={scopes}
          ariaLabel="Commit list"
          onChange={(v) => h.scope(v === 'all')}
        />
        <span className="sp" />
        <IconButton
          icon={folded ? 'cd' : 'cu'}
          label={folded ? 'Show commits' : 'Collapse commits'}
          size="s"
          ghost
          aria-expanded={!folded}
          onClick={toggle}
        />
      </div>
      {!folded && (
        <div className="cr-commits" ref={scroll}>
          {connected && (
            <span
              className="cr-connector"
              style={{ top: Math.min(top, bottom) * 48 + 24, height: Math.abs(top - bottom) * 48 }}
            />
          )}
          {h.commits.map((c) => {
            const side = c.oid === to ? 'to' : c.oid === from ? 'from' : null;
            const label = side === 'to' ? 'To' : side === 'from' ? 'From' : 'Compare';
            return (
              <div key={c.oid} data-commit={c.oid} className="cr-commit" data-end={side ?? undefined}>
                <button
                  type="button"
                  className="bare cr-handle"
                  aria-label={side ? `Drag ${label} commit, or select ${c.short}` : `Compare from ${c.short}`}
                  title={side ? 'Drag to another commit' : 'Set as From'}
                  onClick={(e) => {
                    // A captured pointer generates a trailing click on the original row.
                    // Keyboard activation has no pointer-up, so only it selects here.
                    if (!e.detail) h.pick(side ?? 'from', c);
                  }}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    dragTo({ side: side ?? 'from', oid: c.oid });
                  }}
                  onPointerMove={(e) => {
                    if (!drag || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
                    const bounds = scroll.current?.getBoundingClientRect();
                    if (bounds && scroll.current)
                      scroll.current.scrollTop +=
                        e.clientY < bounds.top + 16 ? -12 : e.clientY > bounds.bottom - 16 ? 12 : 0;
                    const oid = hit(e);
                    if (oid && drag.oid !== oid) dragTo({ ...drag, oid });
                  }}
                  onPointerUp={(e) => {
                    if (!drag) return;
                    const oid = hit(e);
                    const end = oid && h.byId.get(oid);
                    if (end) h.pick(drag.side, end);
                    dragTo(null);
                  }}
                  onLostPointerCapture={() => dragTo(null)}
                >
                  <span className={side === 'from' ? 'cr-dot' : 'cr-dot solid'} />
                </button>
                <button
                  type="button"
                  className="bare cr-commit-info"
                  data-testid="commit-row"
                  aria-current={side === 'to'}
                  title={`${c.subject}\n${c.body ?? ''}\n${c.author} · ${c.oid}`}
                  onClick={(e) => (e.shiftKey ? h.pick('from', c) : h.single(c))}
                  onKeyDown={(e) => {
                    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                    e.preventDefault();
                    const parent = e.currentTarget.parentElement;
                    const row =
                      e.key === 'ArrowDown' ? parent?.nextElementSibling : parent?.previousElementSibling;
                    const next = row?.querySelector<HTMLButtonElement>('.cr-commit-info');
                    next?.focus();
                    next?.click();
                  }}
                >
                  <span className="ell">{c.subject || c.short}</span>
                  <span className="ell t3 xs">
                    <span className="mono">{c.short}</span> · {c.author} · {relTime(c.date)}{' '}
                    {c.refs.join(', ')}
                  </span>
                </button>
                {side ? (
                  <span className="cr-tag xs">{label}</span>
                ) : (
                  <button
                    type="button"
                    className="btn ghost sm cr-compare"
                    title="Set as From (Shift-click)"
                    onClick={() => h.pick('from', c)}
                  >
                    Compare
                  </button>
                )}
              </div>
            );
          })}
          <div className="cr-page t3 sm">
            {h.error ? (
              <>
                <span>{h.error.message}</span>
                <button type="button" className="btn sm" onClick={h.retry}>
                  Retry history
                </button>
              </>
            ) : h.loading ? (
              'Reading history…'
            ) : h.more ? (
              <button type="button" className="btn sm" onClick={h.next}>
                Load more
              </button>
            ) : !h.commits.length ? (
              'No commits yet'
            ) : null}
          </div>
        </div>
      )}
    </>
  );
}
