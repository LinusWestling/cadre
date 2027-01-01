import { API_KEY_RE, type BackendId, HARNESSES } from '@aieditor/shared';
import { useId, useState } from 'react';
import { useSetApiKey } from './data.ts';
import './apiKey.css';

/** Paste an API key for one agent. It goes to the computer and is never shown again. */
export function ApiKeyForm({
  backend,
  signedIn = false,
  onClose,
  onSaved,
  compact = false,
}: {
  backend: BackendId;
  /** An account is signed in, which some CLIs give up for a key. */
  signedIn?: boolean;
  /** Closes the form: after a save, or without one. Absent: it stays, with no Cancel. */
  onClose?: () => void;
  onSaved?: () => void;
  compact?: boolean;
}) {
  const [key, setKey] = useState('');
  const note = useId();
  const [wrong, setWrong] = useState(false);
  const [save, busy] = useSetApiKey();
  const spec = HARNESSES[backend].apiKey;
  if (!spec) return null;
  return (
    <form
      className="key-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const typed = key.trim();
        if (!typed || busy) return;
        if (!API_KEY_RE.test(typed)) return setWrong(true);
        if (await save(backend, typed)) {
          setKey('');
          onSaved?.();
          onClose?.();
        }
      }}
    >
      <input
        className="in grow"
        type="password"
        autoComplete="off"
        spellCheck={false}
        // biome-ignore lint/a11y/noAutofocus: it opens from its own button
        autoFocus={!!onClose}
        aria-label="API key"
        placeholder="API key"
        value={key}
        disabled={busy}
        aria-invalid={wrong || undefined}
        aria-describedby={wrong ? note : undefined}
        onChange={(e) => {
          setKey(e.currentTarget.value);
          setWrong(false);
        }}
        data-testid="api-key"
      />
      <button
        type="submit"
        className="btn pri"
        disabled={busy || !key.trim()}
        aria-busy={busy}
        data-testid="save-key"
      >
        {busy && !compact ? 'Saving…' : 'Save'}
      </button>
      {onClose && (
        <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>
          Cancel
        </button>
      )}
      {!compact && (
        <a className="key-form-link" href={spec.url} target="_blank" rel="noopener noreferrer">
          Get key
        </a>
      )}
      {wrong && (
        <p className="key-form-note bad-t" role="alert" id={note}>
          Invalid API key.
        </p>
      )}
      {spec.endsSignIn && signedIn && <p className="key-form-note">Signs you out of your account.</p>}
    </form>
  );
}
