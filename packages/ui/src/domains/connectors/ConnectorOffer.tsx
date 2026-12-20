import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../../design/Icon.tsx';
import { ConnectorForm } from './ConnectorForm.tsx';
import { useConnectorChecks, useConnectorProposal, useConnectors } from './data.ts';
import { proposedDraft } from './logic.ts';

export function ConnectorOffer({ sessionId }: { sessionId: string }) {
  const { proposal, respond, busy } = useConnectorProposal(sessionId);
  const [review, setReview] = useState<string | null>(null);
  if (!proposal) return null;
  return (
    <div className="cn-offer row wrap gap-2" data-testid="connector-offer">
      <Icon name="link" />
      <div className="stack grow min0">
        <b>Add {proposal.name}?</b>
        <span className="sm t2">
          {proposal.transport === 'stdio' ? 'Local command' : 'Remote server'} · All agents in new sessions
        </span>
      </div>
      <button type="button" className="btn sm" disabled={busy} onClick={() => void respond(proposal.id)}>
        Dismiss
      </button>
      <button type="button" className="btn sm pri" disabled={busy} onClick={() => setReview(proposal.id)}>
        Review setup
      </button>
      {review === proposal.id &&
        createPortal(
          <Review
            draft={proposedDraft(proposal)}
            busy={busy}
            onClose={() => setReview(null)}
            onSave={(d) => void respond(proposal.id, d)}
          />,
          document.body,
        )}
    </div>
  );
}

function Review(
  props: Pick<React.ComponentProps<typeof ConnectorForm>, 'draft' | 'busy' | 'onClose' | 'onSave'>,
) {
  const { connectors } = useConnectors();
  const { testDraft } = useConnectorChecks();
  return (
    <ConnectorForm {...props} proposed taken={connectors?.map((c) => c.name) ?? []} onTest={testDraft} />
  );
}
