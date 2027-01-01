import {
  APP_NAME,
  type Connector,
  type ConnectorCheck,
  HUB_MCP_NAME,
  type McpImportDraft,
  PROVIDERS,
} from '@aieditor/shared';
import { useLayoutEffect, useMemo, useState } from 'react';
import { latest } from '../../api/latest.ts';
import { SettingsGroup, SettingsRow } from '../../design/layout.tsx';
import { Modal } from '../../design/Modal.tsx';
import { StatusNote } from '../../design/StatusNote.tsx';
import { ConnectorForm } from '../../domains/connectors/ConnectorForm.tsx';
import { useMcpImports } from '../../domains/connectors/data.ts';
import { importConflicts, importDraft, unreviewedEndpoint } from '../../domains/connectors/import.ts';
import type { ConnectorDraft } from '../../domains/connectors/logic.ts';

type Step =
  | { kind: 'conflict'; incoming: McpImportDraft }
  | { kind: 'review'; incoming: McpImportDraft; draft: ConnectorDraft; reviewed: string[] };

const sourceOf = (incoming: McpImportDraft) => `${PROVIDERS[incoming.provider].label} · ${incoming.source}`;

export function IntegrationImport({
  repoId,
  installed,
  onExisting,
  onTest,
  onSave,
  onSaved,
  onClose,
}: {
  repoId: string | undefined;
  installed: Connector[] | undefined;
  onExisting: (connector: Connector) => void;
  onTest: (draft: ConnectorDraft, reviewed: string[]) => Promise<ConnectorCheck>;
  onSave: (draft: ConnectorDraft, reviewed: string[], check: ConnectorCheck | undefined) => Promise<boolean>;
  onSaved: (name: string, enabled: boolean) => void;
  onClose: () => void;
}) {
  const { data, error, loading, reload } = useMcpImports(repoId);
  const [step, setStep] = useState<Step | null>(null);
  const completion = useMemo(latest, []);
  useLayoutEffect(() => completion.cancel, [completion]);
  const back = () => {
    setStep(null);
    reload();
  };
  const review = (incoming: McpImportDraft, conflicts: Connector[]) => {
    setStep({
      kind: 'review',
      incoming,
      draft: importDraft(incoming, installed ?? [], conflicts.length > 0),
      reviewed: conflicts.map((c) => c.name),
    });
  };

  if (step?.kind === 'review') {
    const { incoming, draft, reviewed } = step;
    const omitted =
      draft.transport === 'stdio' && !draft.command
        ? 'Enter a command you trust.'
        : draft.transport !== 'stdio' && !draft.url
          ? 'Enter the server address without credentials.'
          : '';
    return (
      <ConnectorForm
        draft={draft}
        title={`Import ${incoming.name}`}
        note={[`From ${sourceOf(incoming)}.`, omitted].filter(Boolean).join(' ')}
        taken={[HUB_MCP_NAME, ...(installed ?? []).map((c) => c.name)]}
        validate={(next) =>
          !installed || unreviewedEndpoint(next, installed, reviewed)
            ? 'Integrations changed. Go back and review again.'
            : null
        }
        onClose={back}
        onTest={(d) => onTest(d, reviewed)}
        onSave={async (d, check) => {
          const current = completion.begin();
          const saved = await onSave(d, reviewed, check);
          if (saved && current()) onSaved(d.name.trim(), d.enabled);
          return saved;
        }}
      />
    );
  }
  if (step?.kind === 'conflict') {
    const { incoming } = step;
    const conflicts = importConflicts(incoming, installed ?? []);
    return (
      <Modal
        title="Resolve duplicate"
        glyph="link"
        glyphTone="warn"
        closeButton
        onClose={back}
        footer={
          <>
            <button type="button" className="btn" onClick={back}>
              Back
            </button>
            <span className="sp" />
            <button
              type="button"
              className="btn pri"
              disabled={!installed}
              onClick={() => review(incoming, conflicts)}
            >
              {conflicts.length ? 'Rename copy' : 'Review'}
            </button>
          </>
        }
      >
        <div className="stack gap-3">
          {!!conflicts.length && (
            <p className="m0 sm">{incoming.name} matches an installed name or server.</p>
          )}
          {!!conflicts.length && (
            <SettingsGroup title={`In ${APP_NAME}`}>
              {conflicts.map((c) => (
                <SettingsRow key={c.name} label={c.name}>
                  <button
                    type="button"
                    className="btn sm"
                    aria-label={`Open ${c.name}`}
                    onClick={() => onExisting(c)}
                  >
                    Open
                  </button>
                </SettingsRow>
              ))}
            </SettingsGroup>
          )}
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title="Import integrations"
      glyph="download"
      glyphTone="accent"
      closeButton
      onClose={onClose}
      footer={
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="stack gap-3">
        {(loading || (!installed && !error)) && (
          <span className="sm t2" role="status">
            {loading ? 'Reading configurations' : 'Loading integrations'}
          </span>
        )}
        {error && (
          <StatusNote title="Couldn’t read agent configurations" tone="error">
            <button className="btn sm" type="button" onClick={reload}>
              Retry
            </button>
          </StatusNote>
        )}
        {!loading && data?.length === 0 && <p className="m0 sm t2">No MCP servers found</p>}
        {[...new Set(data?.map((incoming) => incoming.provider))].map((provider) => {
          const entries = data?.filter((incoming) => incoming.provider === provider);
          if (!entries?.length) return null;
          return (
            <SettingsGroup key={provider} title={PROVIDERS[provider].label}>
              {entries.map((incoming, i) => {
                const conflicts = importConflicts(incoming, installed ?? []);
                return (
                  <SettingsRow
                    // biome-ignore lint/suspicious/noArrayIndexKey: one immutable discovery snapshot; distinct source names can normalize to the same draft name
                    key={`${incoming.scope}:${incoming.source}:${incoming.name}:${i}`}
                    label={incoming.name}
                    hint={`${incoming.source}${incoming.enabled ? '' : ' · Off'}`}
                  >
                    <button
                      type="button"
                      className="btn sm"
                      aria-label={
                        conflicts.length
                          ? `Resolve duplicate for ${incoming.name}`
                          : `Review ${incoming.name}`
                      }
                      disabled={!installed || loading}
                      onClick={() =>
                        conflicts.length ? setStep({ kind: 'conflict', incoming }) : review(incoming, [])
                      }
                    >
                      {conflicts.length ? 'Resolve duplicate' : 'Review'}
                    </button>
                  </SettingsRow>
                );
              })}
            </SettingsGroup>
          );
        })}
      </div>
    </Modal>
  );
}
