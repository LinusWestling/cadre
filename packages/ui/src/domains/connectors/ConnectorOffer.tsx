import { useState } from 'react';
import type { Origin } from '../../design/motion.ts';
import { StatusNote } from '../../design/StatusNote.tsx';
import { overlays } from '../../state/overlays.ts';
import { ConnectorForm } from './ConnectorForm.tsx';
import { useConnectorChecks, useConnectorProposal, useConnectors, useStartConnectorSetup } from './data.ts';
import { IntegrationMark } from './IntegrationMark.tsx';
import { connectorDetail, connectorKind, proposedDraft } from './logic.ts';

export function ConnectorOffer({ sessionId }: { sessionId: string }) {
  const { proposal, receipt, respond, busy } = useConnectorProposal(sessionId);
  const startSetup = useStartConnectorSetup();
  const [review, setReview] = useState<{ id: string; origin: Origin | null } | null>(null);
  if (!proposal && !receipt) return null;
  return (
    <div className="stack gap-2" data-testid="connector-offer">
      {proposal && (
        <div className="cn-offer stack gap-2">
          <div className="row gap-2">
            <IntegrationMark name={proposal.name} connectors={undefined} />
            <div className="stack grow min0">
              <b>Connect {proposal.name}?</b>
              <span className="sm t2">{connectorKind(proposal)}</span>
            </div>
          </div>
          <div className="cn-address mono sm t2">{connectorDetail(proposal)}</div>
          <div className="row wrap gap-2">
            <span className="sp" />
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() => void respond(proposal.id)}
            >
              Dismiss
            </button>
            <button
              type="button"
              className="btn sm pri"
              disabled={busy}
              onClick={(event) =>
                setReview({
                  id: proposal.id,
                  origin: event.detail ? event.currentTarget.getBoundingClientRect() : null,
                })
              }
            >
              Connect
            </button>
          </div>
          {review?.id === proposal.id && (
            <Review
              key={proposal.id}
              origin={review.origin}
              draft={proposedDraft(proposal)}
              onClose={() => setReview(null)}
              onSave={async (draft, check) => {
                const saved = await respond(proposal.id, { draft, check });
                if (saved) setReview((current) => (current === review ? null : current));
                return saved;
              }}
            />
          )}
        </div>
      )}
      {receipt && (
        <div className="cn-offer stack gap-2">
          <StatusNote title={`${receipt.name} ${receipt.connected ? 'connected' : 'saved'}`} tone="ok">
            {receipt.enabled &&
              (receipt.connected
                ? 'New sessions can use it.'
                : 'Sign in from a new session, with your agent’s MCP sign-in.')}
          </StatusNote>
          <div className="row wrap gap-2">
            <button
              type="button"
              className="btn sm pri"
              onClick={() => overlays.openIntegrations(receipt.name)}
            >
              View integrations
            </button>
            <button type="button" className="btn sm" onClick={() => startSetup()}>
              Connect another
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Review(
  props: Pick<React.ComponentProps<typeof ConnectorForm>, 'draft' | 'onClose' | 'onSave' | 'origin'>,
) {
  const { connectors } = useConnectors();
  const { testDraft } = useConnectorChecks();
  return (
    <ConnectorForm
      {...props}
      title={`Connect ${props.draft.name}`}
      taken={connectors?.map((c) => c.name) ?? []}
      onTest={testDraft}
    />
  );
}
