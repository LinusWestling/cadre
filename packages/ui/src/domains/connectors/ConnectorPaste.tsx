import { type ReactNode, useState } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { Disclosure } from '../../design/layout.tsx';
import { Modal } from '../../design/Modal.tsx';
import type { Origin } from '../../design/motion.ts';
import { TextArea } from '../TextArea.tsx';
import { type ConnectorDraft, parseSnippet, pastedSetup } from './logic.ts';

const examples = {
  URL: 'https://mcp.context7.com/mcp',
  Command: 'npx -y @playwright/mcp@latest',
  TOML: '[mcp_servers.context7]\nurl = "https://mcp.context7.com/mcp"',
  JSON: '{ "mcpServers": { "context7": { "url": "https://mcp.context7.com/mcp" } } }',
};

export function ConnectorPaste({
  draft,
  origin,
  snippet,
  setSnippet,
  review,
  close,
  actions,
}: {
  draft: ConnectorDraft;
  origin: Origin | null;
  snippet: string;
  setSnippet: (text: string) => void;
  review: (draft: ConnectorDraft) => void;
  close: () => void;
  actions?: ReactNode;
}) {
  const [help, setHelp] = useState(false);
  const [setupNote, setSetupNote] = useState<string | null>(null);
  return (
    <Modal
      title="Add manually"
      origin={origin}
      className="cn-dialog"
      glyph="link"
      glyphTone="accent"
      size="l"
      onClose={close}
      testId="connector-form"
      closeButton
      footer={
        <>
          <button
            type="button"
            className="btn"
            data-testid="connector-manual"
            onClick={() => review({ ...draft, transport: 'http' })}
          >
            Enter fields
          </button>
          <span className="sp" />
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="btn pri"
            disabled={!snippet.trim()}
            data-testid="connector-review"
            onClick={() => {
              const next = parseSnippet(snippet);
              if (next) review(next);
              else
                setSetupNote(
                  pastedSetup(snippet) ??
                    'Couldn’t read this setup. Check the URL, command, JSON or TOML, or enter it manually.',
                );
            }}
          >
            Review setup
          </button>
        </>
      }
    >
      <div className="stack gap-3">
        <p className="m0 sm t2">
          Paste an MCP server address, command, JSON or TOML configuration. You’ll review it before saving.
        </p>
        <label className="cn-fld">
          <span className="cn-lbl">MCP setup</span>
          <TextArea
            code
            className="in kn-ta mono"
            rows={5}
            spellCheck={false}
            placeholder="Paste a server URL, command, JSON or TOML configuration"
            value={snippet}
            onChange={(e) => {
              setSnippet(e.currentTarget.value);
              setSetupNote(null);
            }}
            data-testid="connector-paste"
          />
        </label>
        <div className="row wrap gap-2">
          <span className="sm t2">Try a sample</span>
          {Object.entries(examples).map(([label, sample]) => (
            <button
              type="button"
              className="btn sm"
              key={label}
              onClick={() => {
                setSnippet(sample);
                setSetupNote(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {setupNote && (
          <span className="sm warn-t" role="status" data-testid="connector-setup-note">
            {setupNote}
          </span>
        )}
        <span className="row gap-2 sm t2">
          <Icon name="lock" size="s" /> Enter credentials in the review.
        </span>
        {actions && <div className="row wrap gap-2">{actions}</div>}
        <Disclosure label="Where do I find this?" open={help} onToggle={() => setHelp(!help)}>
          <p className="m0 t2 sm">
            Look for MCP setup in the service’s documentation. Copy the server address, the full command or
            the <code>mcpServers</code> JSON or <code>mcp_servers</code> TOML block.
          </p>
        </Disclosure>
      </div>
    </Modal>
  );
}
