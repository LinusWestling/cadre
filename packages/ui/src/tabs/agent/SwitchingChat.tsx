import type { SessionSummary } from '@aieditor/shared';
import { useLayoutEffect, useRef } from 'react';
import { Pane } from '../../design/Pane.tsx';
import { ProviderDot } from '../../design/ProviderDot.tsx';
import { AgentMessage } from '../../domains/sessions/components/AgentMessage.tsx';
import { UserMessageText } from '../../domains/sessions/components/UserMessageText.tsx';
import { useTranscript } from '../../domains/sessions/data.ts';
import { orderItems } from '../../domains/sessions/timeline.ts';
import { Composer } from './Composer.tsx';
import { TranscriptStatus } from './TranscriptStatus.tsx';

const opening = 'Opening repository…';

// Git can take longer than the transcript, especially across Windows checkouts.
// Keep the destination read-only until its workspace owns the composer and links.
export function SwitchingChat({ session }: { session: SessionSummary }) {
  const { items, loaded, error } = useTranscript(session.id);
  const scroll = useRef<HTMLDivElement>(null);
  const latest = orderItems(items)
    .main.filter((item) => item.kind === 'agent' || item.kind === 'user')
    .slice(-6);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el) el.scrollTop = el.scrollHeight;
  });
  return (
    <Pane className="grow rel" aria-busy="true" data-testid="switching-chat">
      <div className="col grow ag-main">
        <div className="ph ag-ph">
          <ProviderDot provider={session.provider} />
          <span className="ttl">{session.title}</span>
          <span className="t3 sm ell" role="status">
            {opening}
          </span>
        </div>
        <div className="fill rel">
          <div className="ag-scroll" ref={scroll}>
            <div className="stream ag-stream">
              {(error || (!latest.length && !loaded)) && <TranscriptStatus loaded={loaded} error={error} />}
              <div className="ag-tl" inert>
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
        <div inert>
          <Composer
            draftKey={session.id}
            placeholder="Message…"
            controlsLocked={opening}
            disabled
            mode={session.mode}
            provider={session.provider}
            working={false}
            info={undefined}
            picker={null}
            onSend={() => false}
            onMode={() => {}}
          />
        </div>
      </div>
    </Pane>
  );
}
