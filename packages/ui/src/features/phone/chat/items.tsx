import type { ChatItem, PermissionRequest, ProviderId, ToolCall } from '@aieditor/shared';
import { useState } from 'react';
import { Icon } from '../../../design/Icon.tsx';
import { ChatImages } from '../../../domains/sessions/components/ChatImages.tsx';
import { HubReport } from '../../../domains/sessions/components/HubReport.tsx';
import { KindLabel } from '../../../domains/sessions/components/KindLabel.tsx';
import { Markdown } from '../../../domains/sessions/components/Markdown.tsx';
import {
  PermissionButtons,
  usePermissionAnswer,
} from '../../../domains/sessions/components/PermissionButtons.tsx';
import { UserMessageStatus, useUnsent } from '../../../domains/sessions/components/UserMessageStatus.tsx';
import { UserMessageText } from '../../../domains/sessions/components/UserMessageText.tsx';
import { toolMeta } from '../../../domains/sessions/logic.ts';
import type { UserItem } from '../../../domains/sessions/timeline.ts';
import { shortPath } from '../logic.ts';
import type { PhoneNav } from '../PhoneMain.tsx';

/* The phone chat's items (ph-chat, ph-report, ph-ask, ph-stale): one card per transcript item. */

function ToolCard({ t, nav }: { t: ToolCall; nav: PhoneNav }) {
  const [open, setOpen] = useState(false);
  const m = toolMeta(t);
  const live = t.status === 'running';
  // An edit waiting for approval is not applied yet: say so instead of showing it as a change.
  const meta =
    t.status === 'awaiting-permission' ? (
      <span className="acc">{m.statusText}</span>
    ) : t.changes?.length ? (
      <>
        <span className="acc">+{m.add}</span> <span className="bad-t">−{m.del}</span>
      </>
    ) : m.statusText ? (
      <span className="bad-t">{m.statusText}</span>
    ) : (
      ''
    );
  const canOpen = !!(t.output || t.changes?.length);
  return (
    <div className={`tc${live ? ' live' : ''}${t.status === 'failed' ? ' bad' : ''}`}>
      <button
        type="button"
        className="bare h"
        aria-expanded={canOpen ? open : undefined}
        style={canOpen ? undefined : { cursor: 'default' }}
        onClick={() => canOpen && setOpen(!open)}
      >
        {live && <span className="dot run" />}
        <KindLabel kind={t.kind} />
        <span className="ttl">{t.title}</span>
        <span className="sp" />
        <span className="meta">{meta}</span>
      </button>
      {open && t.output && <div className="out pre-wrap pclip">{t.output}</div>}
      {open &&
        t.changes?.map((c) => (
          <button
            type="button"
            key={c.path}
            className="row sm btn ghost pfile"
            onClick={() => nav.diffFile(c.path)}
          >
            <Icon name="file" size="s" />
            <span className="mono ell">{c.path}</span>
            <span className="acc">+{c.additions}</span>
            <span className="bad-t">−{c.deletions}</span>
          </button>
        ))}
    </div>
  );
}

/** A user message; queued or not-sent ones (sent while the agent was busy) say so, as on the desktop. */
function UserMsg({ it, sessionId }: { it: UserItem; sessionId: string }) {
  const unsent = useUnsent(sessionId);
  const d = it.delivery;
  return (
    <>
      {it.images?.length ? (
        <div className="pimgs">
          <ChatImages sessionId={sessionId} images={it.images} />
        </div>
      ) : null}
      <div className={`msg me${d === 'queued' || d === 'not-sent' ? ' pending' : ''}`}>
        <UserMessageText text={it.text} />
      </div>
      <UserMessageStatus itemId={it.id} delivery={d} onUnsent={unsent} className="pdeliv" testIds="ph" />
    </>
  );
}

const HUB_TITLE = { report: 'Report', task: 'Task' } as Record<string, string>;
const HUB_SIDE = { report: 'from child', task: 'from parent' } as Record<string, string>;

export function Item({
  it,
  nav,
  providerOf,
  sessionId,
}: {
  it: ChatItem;
  nav: PhoneNav;
  providerOf: (id: string) => ProviderId;
  sessionId: string;
}) {
  switch (it.kind) {
    case 'user':
      return <UserMsg it={it} sessionId={sessionId} />;
    case 'agent':
      return (
        <div className="msg">
          <Markdown text={it.text} sessionId={sessionId} />
        </div>
      );
    case 'thought':
      return <div className="t3 xs pthought">{it.text.slice(0, 280)}</div>;
    case 'tool':
      return <ToolCard t={it.toolCall} nav={nav} />;
    case 'plan':
      return (
        <div className="tc">
          <div className="h">
            <span className="kind">
              <Icon name="read" />
              plan
            </span>
            <span className="sp" />
            <span className="meta">
              {it.entries.filter((e) => e.status === 'completed').length}/{it.entries.length}
            </span>
          </div>
          <div className="bd stack sm gap-1">
            {it.entries.map((e) => (
              <div key={e.content} className={e.status === 'completed' ? 't3' : ''}>
                {e.status === 'completed' ? '✓' : e.status === 'in_progress' ? '›' : '·'} {e.content}
              </div>
            ))}
          </div>
        </div>
      );
    case 'hub': {
      const report = it.direction === 'report';
      return (
        <HubReport
          provider={providerOf(it.fromSessionId)}
          title={HUB_TITLE[it.direction] ?? 'Message'}
          side={<span className="meta">{HUB_SIDE[it.direction] ?? 'hub'}</span>}
          avatarSize="s"
          dot={report ? 'done' : 'idle'}
          testId="ph-hub"
          direction={it.direction}
        >
          <blockquote className="sm pre-wrap pquote">{it.text}</blockquote>
          {report && (
            <>
              <button type="button" className="btn lg block" onClick={() => nav.chat(it.fromSessionId)}>
                Open that session
              </button>
              <div className="t3 xs">Merge a worktree from your computer.</div>
            </>
          )}
        </HubReport>
      );
    }
    case 'system':
      if (it.code === 'yolo-on' || it.code === 'yolo-off') {
        return (
          <div className={`pmode-event${it.code === 'yolo-on' ? ' warn-t' : ''}`}>
            <Icon name="bolt" size="s" />
            <span>{it.text}</span>
          </div>
        );
      }
      return (
        <div className={`tc ${it.level === 'error' ? 'bad' : it.level === 'warn' ? 'warn' : ''}`}>
          <div className="h">
            <span className="kind">
              <Icon name={it.level === 'info' ? 'help' : 'warn'} />
              {it.code === 'claude-side-answer' ? 'Side answer' : (it.code ?? it.level)}
            </span>
          </div>
          <div className="out pre-wrap">
            {it.code === 'claude-side-answer' ? <Markdown text={it.text} sessionId={sessionId} /> : it.text}
          </div>
        </div>
      );
  }
}

/** A pending permission request of this session, answered with the shared buttons (plan approval too). */
export function AskCard({ p }: { p: PermissionRequest }) {
  const { answer, busy } = usePermissionAnswer(p);
  return (
    <div className="tc ask" data-testid="ph-ask">
      <div className="h">
        <span className="dot wait" />
        <span className="ttl">{p.title}</span>
        <span className="sp" />
        {p.kind === 'network' && (
          <span className="chip warn">
            <Icon name="globe" size="s" />
            network
          </span>
        )}
      </div>
      {p.detail.command && <div className="cmd pask-cmd">{p.detail.command}</div>}
      {p.detail.url && <div className="cmd nop">{p.detail.url}</div>}
      {p.detail.paths?.length ? <div className="cmd nop">{p.detail.paths.join('\n')}</div> : null}
      <div className="bd stack pask">
        {p.detail.cwd && <div className="t3 xs">in {shortPath(p.detail.cwd)}</div>}
        <PermissionButtons req={p} answer={answer} busy={busy} layout="stack" />
      </div>
    </div>
  );
}

/** ph-stale: the push said "approval needed", but it was answered elsewhere already. */
export function StaleCard() {
  return (
    <div className="card pad stack gap-1h" data-testid="ph-stale">
      <div className="row">
        <span className="ck">
          <span className="ic ok">
            <Icon name="check" size="s" />
          </span>
        </span>
        <b className="sm">Already handled</b>
      </div>
      <div className="t2 sm">That request was answered on the computer or ended. Nothing to do here.</div>
    </div>
  );
}
