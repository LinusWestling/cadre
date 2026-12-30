import {
  APP_NAME,
  type Connector,
  type ConnectorCheck,
  HUB_MCP_NAME,
  type McpImportDraft,
  PROVIDERS,
} from '@aieditor/shared';
import { useEffect, useMemo, useState } from 'react';
import { latest } from '../../api/latest.ts';
import { Icon } from '../../design/Icon.tsx';
import { SettingsGroup } from '../../design/layout.tsx';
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
  saving,
  onExisting,
  onTest,
  onSave,
  onSaved,
  onClose,
}: {
  repoId: string | undefined;
  installed: Connector[] | undefined;
  saving: boolean;
  onExisting: (connector: Connector) => void;
  onTest: (draft: ConnectorDraft, reviewed: string[]) => Promise<ConnectorCheck>;
  onSave: (draft: ConnectorDraft, reviewed: string[]) => Promise<boolean>;
  onSaved: (name: string) => void;
  onClose: () => void;
}) {
  const { data, error, loading, reload } = useMcpImports(repoId);
  const [step, setStep] = useState<Step | null>(null);
  const completion = useMemo(latest, []);
  useEffect(() => completion.cancel, [completion]);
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
        ? 'Enter a trusted start command and its arguments.'
        : draft.transport !== 'stdio' && !draft.url
          ? 'Enter the server address without credentials.'
          : '';
    return (
      <ConnectorForm
        draft={draft}
        source={sourceOf(incoming)}
        reviewNote={[omitted, 'Enter any required credentials to test the connection.']
          .filter(Boolean)
          .join(' ')}
        taken={[HUB_MCP_NAME, ...(installed ?? []).map((c) => c.name)]}
        validate={(next) =>
          !installed || unreviewedEndpoint(next, installed, reviewed)
            ? 'Return to Import to review the current installed connections.'
            : null
        }
        busy={saving}
        onClose={back}
        onTest={(d) => onTest(d, reviewed)}
        onSave={async (d) => {
          const current = completion.begin();
          const saved = await onSave(d, reviewed);
          if (saved && current()) onSaved(d.name.trim());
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
              {conflicts.length ? 'Rename copy' : 'Review setup'}
            </button>
          </>
        }
      >
        <div className="stack gap-3">
          <p className="m0 sm">
            {conflicts.length
              ? `${incoming.name} matches an installed name or server. Open the existing setup or give the copy a new name.`
              : 'The matching connection was removed. You can review this setup now.'}
          </p>
          {!!conflicts.length && (
            <SettingsGroup title={`In ${APP_NAME}`}>
              {conflicts.map((c) => (
                <button
                  key={c.name}
                  type="button"
                  className="settings-row cn-entry"
                  onClick={() => onExisting(c)}
                >
                  <span className="grow">
                    {c.name}
                    {c.plugin ? ` · ${c.plugin.id} plugin` : ''}
                  </span>
                  <span>View existing</span>
                </button>
              ))}
            </SettingsGroup>
          )}
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title="Import from an agent"
      glyph="download"
      glyphTone="accent"
      closeButton
      onClose={onClose}
      footer={
        <button type="button" className="btn" onClick={onClose}>
          Done
        </button>
      }
    >
      <div className="stack gap-3">
        <p className="m0 sm t2">
          Copy a server configuration into {APP_NAME} for compatible agents. Review it and enter credentials
          before saving. Your agent files stay untouched.
        </p>
        {(loading || (!installed && !error)) && (
          <span className="sm t2" role="status">
            {loading ? 'Reading agent configurations…' : 'Waiting for installed integrations…'}
          </span>
        )}
        {error && (
          <StatusNote title="Couldn’t read agent configurations" tone="error">
            <button className="btn sm" type="button" onClick={reload}>
              Retry
            </button>
          </StatusNote>
        )}
        {!loading && data?.length === 0 && (
          <p className="m0 sm t2">No MCP servers found in Codex, Claude or Gemini configuration.</p>
        )}
        {(['codex', 'claude', 'gemini'] as const).map((provider) => {
          const entries = data?.filter((incoming) => incoming.provider === provider);
          if (!entries?.length) return null;
          return (
            <SettingsGroup key={provider} title={PROVIDERS[provider].label}>
              {entries.map((incoming, i) => {
                const conflicts = importConflicts(incoming, installed ?? []);
                return (
                  <button
                    // biome-ignore lint/suspicious/noArrayIndexKey: one immutable discovery snapshot; distinct source names can normalize to the same draft name
                    key={`${incoming.scope}:${incoming.source}:${incoming.name}:${i}`}
                    type="button"
                    className="settings-row cn-entry cn-import-entry"
                    disabled={!installed || loading}
                    onClick={() =>
                      conflicts.length ? setStep({ kind: 'conflict', incoming }) : review(incoming, [])
                    }
                  >
                    <span className="stack grow min0">
                      <b>{incoming.name}</b>
                      <span className="sm t2">
                        {incoming.transport.toUpperCase()} · {incoming.scope === 'repo' ? 'Project' : 'User'}{' '}
                        · {incoming.source}
                        {!incoming.enabled ? ' · Off' : ''}
                      </span>
                    </span>
                    <span className="sm">{conflicts.length ? 'Already installed' : 'Review'}</span>
                    <Icon name="cr" size="s" />
                  </button>
                );
              })}
            </SettingsGroup>
          );
        })}
      </div>
    </Modal>
  );
}
