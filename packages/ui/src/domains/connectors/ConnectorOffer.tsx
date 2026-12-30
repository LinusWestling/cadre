import { useState } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { Glyph } from '../../design/layout.tsx';
import type { Origin } from '../../design/motion.ts';
import { StatusNote } from '../../design/StatusNote.tsx';
import { overlays } from '../../state/overlays.ts';
import { CheckResult, ConnectorForm } from './ConnectorForm.tsx';
import { useConnectorChecks, useConnectorProposal, useConnectors, useStartConnectorSetup } from './data.ts';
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
            <Glyph icon="link" size="l" />
            <div className="stack grow min0">
              <b>Connect {proposal.name}?</b>
              <span className="sm t2">{connectorKind(proposal)} · Available in new sessions</span>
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
              Review setup
            </button>
          </div>
          {review?.id === proposal.id && (
            <Review
              key={proposal.id}
              origin={review.origin}
              draft={proposedDraft(proposal)}
              busy={busy}
              onClose={() => setReview(null)}
              onSave={async (draft, check) => {
                const saved = await respond(proposal.id, { draft, check });
                if (saved) setReview(null);
                return saved;
              }}
            />
          )}
        </div>
      )}
      {receipt && (
        <div className="cn-offer stack gap-2">
          <StatusNote title={`${receipt.name} saved`} tone="ok">
            Available in new sessions and after running agents restart.
            {!receipt.check.ok && ' Sign in through your agent’s MCP sign-in flow.'}
          </StatusNote>
          <CheckResult check={receipt.check} />
          <div className="row wrap gap-2">
            <button
              type="button"
              className="btn sm pri"
              onClick={() => overlays.openIntegrations(receipt.name)}
            >
              View integrations <Icon name="right" size="s" />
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
  props: Pick<React.ComponentProps<typeof ConnectorForm>, 'draft' | 'busy' | 'onClose' | 'onSave' | 'origin'>,
) {
  const { connectors } = useConnectors();
  const { testDraft } = useConnectorChecks();
  return (
    <ConnectorForm
      {...props}
      source="Agent proposal"
      taken={connectors?.map((c) => c.name) ?? []}
      onTest={testDraft}
    />
  );
}
