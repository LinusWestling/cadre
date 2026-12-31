import { type ChatItem, formatTool, type ToolCall } from '@aieditor/shared';
import { memo, useState } from 'react';
import { Icon } from '../../../design/Icon.tsx';
import { AgentMessage } from '../../../domains/sessions/components/AgentMessage.tsx';
import { ChatImages } from '../../../domains/sessions/components/ChatImages.tsx';
import { Markdown } from '../../../domains/sessions/components/Markdown.tsx';
import { MessageBubble } from '../../../domains/sessions/components/MessageBubble.tsx';
import { UserMessageStatus, useUnsent } from '../../../domains/sessions/components/UserMessageStatus.tsx';
import { UserMessageText } from '../../../domains/sessions/components/UserMessageText.tsx';
import { toolMeta } from '../../../domains/sessions/logic.ts';
import type { UserItem } from '../../../domains/sessions/timeline.ts';

import type { PhoneNav } from '../nav.ts';

/* The phone chat's items (ph-chat, ph-report, ph-stale): one block per transcript item. */

function ToolRow({ t, nav }: { t: ToolCall; nav: PhoneNav }) {
  const [open, setOpen] = useState(false);
  const m = toolMeta(t);
  const f = formatTool(t.kind, t.title);
  const live = t.status === 'running' || t.status === 'pending';
  // The row shows a short form, cut to one line: open, the step is there in full.
  const full = t.changes?.some((c) => c.path === t.title) ? '' : t.title;
  const summary = (
    <>
      {live ? (
        <span className="dot run" role="img" aria-label="Running" />
      ) : (
        <Icon name={m.statusText ? 'warn' : m.icon} size="s" />
      )}
      <span className={`pstep-t${f.mono ? ' mono' : ''}`}>{f.text}</span>
      {/* An edit waiting for approval is not applied yet: say so instead of showing it as a change. */}
      {t.status === 'awaiting-permission' ? (
        <span className="pstep-m need">{m.statusText}</span>
      ) : t.changes?.length ? (
        <span className="pstep-m">
          +{m.add} −{m.del}
        </span>
      ) : (
        m.statusText && <span className="pstep-m bad-t">{m.statusText}</span>
      )}
    </>
  );
  return (
    <div className="pstep" data-testid="ph-tool">
      <button type="button" className="pstep-h" aria-expanded={open} onClick={() => setOpen(!open)}>
        {summary}
        <Icon name={open ? 'cu' : 'cd'} size="s" />
      </button>
      {open && full && <div className="pcode pstep-full">{full}</div>}
      {open && t.output && <pre className="pcode pclip">{t.output}</pre>}
      {open &&
        t.changes?.map((c) => (
          <div key={c.path} className="pfile">
            <span className="mono ell">{c.path}</span>
            <span className="t3">
              +{c.additions} −{c.deletions}
            </span>
          </div>
        ))}
      {open && t.childSessionId && (
        <button type="button" className="btn lg block" onClick={() => nav.chat(t.childSessionId as string)}>
          Open its chat
        </button>
      )}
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
      <MessageBubble
        copy={{ label: 'Copy message', text: it.text }}
        className={`msg me${d === 'queued' || d === 'not-sent' ? ' pending' : ''}`}
      >
        <UserMessageText text={it.text} />
      </MessageBubble>

      <UserMessageStatus
        itemId={it.id}
        delivery={d}
        queueUntil={it.queueUntil}
        onUnsent={unsent}
        className="pdeliv"
        testIds="ph"
      />
    </>
  );
}

/** Memoised: a streaming message changes one item many times a second, the others keep their identity. */
export const Item = memo(function Item({
  it,
  nav,
  sessionId,
}: {
  it: ChatItem;
  nav: PhoneNav;
  sessionId: string;
}) {
  switch (it.kind) {
    case 'user':
      return <UserMsg it={it} sessionId={sessionId} />;
    case 'agent':
      return (
        <MessageBubble
          copy={it.streaming ? undefined : { label: 'Copy reply', text: it.text }}
          className="msg"
        >
          <AgentMessage item={it} sessionId={sessionId} />
        </MessageBubble>
      );
    case 'thought':
      return <div className="pthought">{it.text.slice(0, 280)}</div>;
    case 'tool':
      return <ToolRow t={it.toolCall} nav={nav} />;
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
    case 'hub':
      return null; // SessionActivity owns quoted text.
    case 'system':
      if (it.code === 'yolo-on' || it.code === 'yolo-off') {
        return (
          <div className={`pmode-event${it.code === 'yolo-on' ? ' warn-t' : ''}`}>
            <Icon name="bolt" size="s" />
            <span>{it.text}</span>
          </div>
        );
      }
      if (it.code === 'claude-side-answer')
        return (
          <div className="tc">
            <div className="h">
              <span className="kind">
                <Icon name="help" />
                Side answer
              </span>
            </div>
            <div className="out pre-wrap">
              <Markdown text={it.text} sessionId={sessionId} />
            </div>
          </div>
        );
      // A note on what happened ("You denied npm install"): a line in the transcript, not a card.
      return (
        <div
          className={`pmode-event ${it.level === 'error' ? 'bad-t' : it.level === 'warn' ? 'warn-t' : ''}`}
        >
          {it.level !== 'info' && <Icon name="warn" size="s" />}
          <span className="pre-wrap">{it.text}</span>
        </div>
      );
  }
});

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
