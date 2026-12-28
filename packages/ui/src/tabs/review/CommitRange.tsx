import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { IconButton } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { reducedMotion, settle } from '../../design/motion.ts';
import { PortalPopover } from '../../design/Popover.tsx';
import { matchCommit } from './comparison.ts';
import type { History } from './useHistory.ts';

export function CommitRange({ history: h }: { history: History }) {
  const [menu, open] = useState<{ side: 'from' | 'to'; anchor: HTMLElement } | null>(null);
  const [search, filter] = useState('');
  const close = useCallback(() => open(null), []);
  const line = useRef<HTMLDivElement>(null);
  const prev = useRef(h.pair);
  const { from, to } = h.pair ?? {};
  useLayoutEffect(() => {
    const old = prev.current;
    prev.current = to ? { from: from ?? null, to } : null;
    if (!old || !from || from === to || old.from !== to || old.to !== from || reducedMotion()) return;
    const slots = line.current?.querySelectorAll<HTMLElement>('.cr-slot-content');
    const a = slots?.[0],
      b = slots?.[1];
    if (!a || !b) return;
    const dx = b.getBoundingClientRect().left - a.getBoundingClientRect().left;
    const moving = [a, b].map((node, i) =>
      node.animate(
        [
          { transform: `translateX(${i ? -dx : dx}px)` },
          {
            transform: `translate(${((i ? -1 : 1) * dx) / 2}px,${i ? 7 : -7}px)`,
            opacity: 0.45,
            offset: 0.46,
          },
          { transform: 'none' },
        ],
        { duration: 285, easing: settle },
      ),
    );
    return () => {
      for (const m of moving) m.cancel();
    };
  }, [from, to]);
  function slot(side: 'from' | 'to', oid?: string | null) {
    const label = side === 'from' ? 'From' : 'To';
    const subject = oid && h.byId.get(oid)?.subject;
    const name = oid ? oid.slice(0, 7) : to ? 'Empty tree' : '—';
    const title = `${label}: ${name} ${subject || ''}`;
    return (
      <div className="cr-end">
        <span className="t3 xs">{label}</span>
        <button
          type="button"
          className="btn sm cr-slot"
          aria-label={title}
          aria-expanded={menu?.side === side}
          title={title}
          disabled={!to}
          onClick={(e) => {
            filter('');
            open({ side, anchor: e.currentTarget });
          }}
        >
          <span className="cr-slot-content">
            <i className={side === 'from' ? 'cr-dot' : 'cr-dot solid'} />
            <span className="mono">{name}</span>
            <span className="t2 ell xs">{subject}</span>
          </span>
          <Icon name="cd" size="s" />
        </button>
      </div>
    );
  }
  const matches = menu ? h.commits.filter((c) => matchCommit(c, search)) : [];
  const choose = (i: number) => {
    const c = matches[i];
    if (c && menu) {
      h.pick(menu.side, c);
      menu.anchor.focus();
      close();
    }
  };
  return (
    <div className="cr-range" ref={line}>
      {slot('from', from)}
      <IconButton
        icon="swap"
        label="Swap commits (X)"
        size="s"
        ghost
        disabled={!from || from === to}
        onClick={h.swap}
        data-testid="swap-commits"
      />
      {slot('to', to)}
      {menu && (
        <PortalPopover
          anchor={menu.anchor}
          width={370}
          fit={390}
          onClose={close}
          onEscape={() => {
            menu.anchor.focus();
            close();
          }}
          testId="commit-picker"
        >
          <label className="in base-filter">
            <Icon name="search" size="s" />
            <input
              // biome-ignore lint/a11y/noAutofocus: opened explicitly to search the log
              autoFocus
              aria-label="Search commits"
              placeholder="Message, author, hash or branch"
              value={search}
              onChange={(e) => filter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  choose(0);
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  document.querySelector<HTMLButtonElement>('.cr-results button')?.focus();
                }
              }}
            />
          </label>
          <fieldset
            className="cr-results"
            onKeyDown={(e) => {
              if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
              e.preventDefault();
              const rows = [...e.currentTarget.querySelectorAll('button')];
              rows[rows.indexOf(e.target as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
            }}
            aria-label="Matching commits"
          >
            {matches.map((c, i) => (
              <button type="button" className="it" key={c.oid} onClick={() => choose(i)}>
                <span className="mono t3 xs">{c.short}</span>
                <span className="ell">{c.subject}</span>
              </button>
            ))}
            {!matches.length && !h.loading && (
              <div className="review-note t2 sm">No matching commits in loaded history.</div>
            )}
            {h.more && (
              <button type="button" disabled={h.loading} className="it" onClick={h.next}>
                Load older commits
              </button>
            )}
            {h.error && (
              <button type="button" className="it" onClick={h.retry}>
                Retry loading commits
              </button>
            )}
            {h.loading && (
              <div role="status" className="review-note t3 sm">
                Reading history…
              </div>
            )}
          </fieldset>
        </PortalPopover>
      )}
    </div>
  );
}
