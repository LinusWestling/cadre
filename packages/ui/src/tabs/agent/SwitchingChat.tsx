import type { SessionSummary } from '@aieditor/shared';
import { useLayoutEffect, useRef } from 'react';
import { ProviderDot } from '../../design/ProviderDot.tsx';
import { AgentMessage } from '../../domains/sessions/components/AgentMessage.tsx';
import { UserMessageText } from '../../domains/sessions/components/UserMessageText.tsx';
import { useTranscript } from '../../domains/sessions/data.ts';
import { orderItems } from '../../domains/sessions/timeline.ts';

// Git can take longer than the transcript, especially across Windows checkouts.
// Keep the destination read-only until its workspace owns the composer and links.
export function SwitchingChat({ session }: { session: SessionSummary }) {
  const { items } = useTranscript(session.id);
  const scroll = useRef<HTMLDivElement>(null);
  const latest = orderItems(items)
    .main.filter((item) => item.kind === 'agent' || item.kind === 'user')
    .slice(-6);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el) el.scrollTop = el.scrollHeight;
  });
  return (
    <section className="panel grow rel" aria-busy="true" data-testid="switching-chat">
      <div className="col grow ag-main">
        <div className="ph ag-ph">
          <ProviderDot provider={session.provider} />
          <span className="ttl">{session.title}</span>
          <span className="t3 sm ell ag-ph-meta">Opening repository…</span>
        </div>
        <div className="fill rel" inert>
          <div className="ag-scroll" ref={scroll}>
            <div className="stream ag-stream">
              <div className="ag-tl">
                {latest.map((item) =>
                  item.kind === 'user' ? (
                    <div className="ag-user" key={item.id}>
                      <div className="ag-bubble me ag-text">
                        <UserMessageText text={item.text} />
                      </div>
                    </div>
                  ) : (
                    <div className="ag-bubble ag-agent" key={item.id}>
                      <AgentMessage item={item} />
                    </div>
                  ),
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
