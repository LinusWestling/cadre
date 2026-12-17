import { APP_NAME } from '@aieditor/shared';
import { useState } from 'react';
import { toastError } from '../../api/action.ts';
import { useNow } from '../../design/hooks/useNow.ts';
import { Icon } from '../../design/Icon.tsx';
import { Glyph } from '../../design/layout.tsx';
import { useApp } from '../../state/app.tsx';
import { enablePush, isStandalone, pushSupported } from './push.ts';

/** Where the phone points: Tailscale's machine.tailnet.ts.net → the machine name, else the whole host. */
const urlHost = () => {
  const h = location.hostname;
  return (h.endsWith('.ts.net') ? h.split('.')[0] : h) || 'your computer';
};
const HOST_KEY = 'pairedHostname';
/** The computer's own name once known (pairing frame or welcome), else the URL's host. */
export const host = () => localStorage.getItem(HOST_KEY) || urlHost();
export const rememberHost = (name: string | undefined) => {
  if (name) localStorage.setItem(HOST_KEY, name);
};

/** ph-install: opened from the QR code in the phone's browser. No token, no API here. */
export function InstallPage({ onOpened }: { onOpened: () => void }) {
  const ios = /iP(hone|ad|od)/.test(navigator.userAgent);
  const steps: Array<[string, string]> = ios
    ? [
        ['Tap', 'Share'],
        ['Choose', 'Add to Home Screen'],
        ['Leave', 'Open as Web App on'],
        ['Open it from', 'the Home Screen'],
      ]
    : [
        ['Open the', 'browser menu'],
        ['Choose', 'Install app or Add to Home screen'],
        ['Open it from', 'the Home Screen'],
      ];
  return (
    <div className="pcenter" data-testid="ph-install">
      <Glyph icon="download" />
      <div className="xl">Install {APP_NAME}</div>
      <div className="t2 sm psub">for {urlHost()}</div>
      <div className="card pad stack gap-3 pleft">
        {steps.map(([a, b], i) => (
          <div className="row sm" key={b}>
            <span className="badge">{i + 1}</span>
            {a} <b>{b}</b>
          </div>
        ))}
      </div>
      <div className="t3 xs">Notifications only work from the installed app.</div>
      <button type="button" className="btn pri lg" onClick={onOpened}>
        I’ve opened the installed app
      </button>
    </div>
  );
}

/** ph-pair (typed code; see W5 hand-over for why there is no in-app camera scan) → ph-confirm words. */
export function PairPage({ onPaired }: { onPaired: () => void }) {
  const { api } = useApp();
  const [code, setCode] = useState('');
  const [words, setWords] = useState<string[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const digits = code.replace(/\D/g, '').slice(0, 8);
  const shown = digits.length > 4 ? `${digits.slice(0, 4)} ${digits.slice(4)}` : digits;

  const pair = async () => {
    setBusy(true);
    setErr(null);
    setWords(null);
    try {
      await api.pair(digits, deviceName(), {
        onWords: (w, _exp, name) => {
          rememberHost(name);
          setWords(w);
        },
      });
      onPaired();
    } catch (e) {
      const c = api.lastClose?.code;
      setErr(
        c === 4429
          ? 'Too many tries. Wait a minute, then try again.'
          : c === 4403
            ? 'Pairing was declined on the computer.'
            : (e as Error).message === 'pairing failed' || c === 4401
              ? 'That code didn’t work. Check the computer for a fresh one.'
              : (e as Error).message,
      );
      setWords(null);
    } finally {
      setBusy(false);
    }
  };

  if (words)
    return (
      <div className="pcenter" data-testid="ph-confirm-wait">
        <div className="xl">Check your computer</div>
        <div className="t2 sm psub">These words should match:</div>
        <div className="card pad pjc">
          <Words words={words} />
        </div>
        <div className="row pjc">
          <span className="ck t2">
            <span className="ic run" />
            Waiting for you to confirm on {host()}…
          </span>
        </div>
      </div>
    );

  return (
    <div className="pcenter" data-testid="ph-pair">
      <div className="xl">Pair this phone</div>
      <div className="t2 sm">
        On your computer open {APP_NAME} → <b>Pair a device</b>, then type the code it shows.
      </div>
      <label className="in mono codein">
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          aria-label="Pairing code"
          value={shown}
          onChange={(e) => setCode(e.target.value)}
          placeholder="0000 0000"
          onKeyDown={(e) => e.key === 'Enter' && digits.length === 8 && pair()}
        />
      </label>
      {err && <div className="chip bad wrap">{err}</div>}
      <button type="button" className="btn pri lg" disabled={digits.length !== 8 || busy} onClick={pair}>
        {busy ? 'Pairing…' : 'Pair'}
      </button>
      {!isStandalone() && (
        <div className="t3 xs">
          Pairing in the browser works, but notifications need the installed app.{' '}
          <a href="/install">Install it first</a>.
        </div>
      )}
    </div>
  );
}

export function Words({ words }: { words: string[] }) {
  return (
    <div className="words" data-testid="phone-words">
      {words.map((w, i) => (
        <span key={w + String(i)} className="pw">
          {i > 0 && <i />}
          {w}
        </span>
      ))}
    </div>
  );
}

/** ph-confirm (after the computer accepted): offer notifications, from a tap. */
export function ConfirmPage({ onDone }: { onDone: () => void }) {
  const { api, toast } = useApp();
  const [busy, setBusy] = useState(false);
  const allow = async () => {
    setBusy(true);
    try {
      const r = await enablePush(api);
      if (r === 'denied') toast('Notifications are off. Turn them on later in your profile.', 'error');
      if (r === 'unsupported')
        toast('This browser can’t show notifications. Use the installed app.', 'error');
    } catch (e) {
      toastError(e, toast);
    }
    setBusy(false);
    onDone();
  };
  return (
    <div className="pcenter" data-testid="ph-confirm">
      <div className="xl">Paired</div>
      <div className="row pjc">
        <span className="ck">
          <span className="ic ok">
            <Icon name="check" size="s" />
          </span>
          Paired with {api.app?.hostname ?? host()}
        </span>
      </div>
      <div className="t2 sm pgap-top">
        Get notified when a top-level session and everything it started are done, or when you need to answer.
      </div>
      {pushSupported() ? (
        <button type="button" className="btn pri lg" disabled={busy} onClick={allow}>
          <Icon name="bell" size="s" />
          Allow notifications
        </button>
      ) : (
        <div className="t3 xs">Notifications need the installed app (Add to Home Screen).</div>
      )}
      <button type="button" className="btn lg ghost" onClick={onDone}>
        Not now
      </button>
    </div>
  );
}

/** ph-offline: app closed, computer asleep or network off. Retries on its own too. */
export function OfflinePage({ lastSeen, onRetry }: { lastSeen: number | null; onRetry: () => void }) {
  useNow(30_000); // re-render, so "last seen" stays current
  const name = host();
  const when = lastSeen
    ? new Date(lastSeen).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : null;
  return (
    <div className="pcenter" data-testid="ph-offline">
      <Glyph icon="off" tone="warn" />
      <div className="xl">{name} is offline</div>
      <div className="t2 sm">
        {when ? `Last seen ${when}. ` : ''}Nothing is running while {APP_NAME} is closed.
      </div>
      <div className="card pad stack pleft">
        {[
          `${APP_NAME} was quit on the computer`,
          'The computer is asleep',
          'The tunnel or VPN is off on the computer or this phone',
        ].map((t) => (
          <div className="row sm" key={t}>
            <span className="dot idle" />
            {t}
          </div>
        ))}
      </div>
      <button type="button" className="btn lg" onClick={onRetry}>
        <Icon name="refresh" size="s" />
        Try again
      </button>
      {/* An installed app has no browser reload button. The pairing is kept. */}
      <button type="button" className="btn lg ghost" onClick={() => location.reload()}>
        Reload app
      </button>
    </div>
  );
}

/** Token revoked on the computer (4410): pair again. Unknown (4401): try again first, then pair. */
export function RevokedPage({
  revoked,
  onPair,
  onRetry,
}: {
  revoked: boolean;
  onPair: () => void;
  onRetry?: (() => void) | undefined;
}) {
  return (
    <div className="pcenter" data-testid="ph-revoked">
      <Glyph icon="lock" tone="bad" />
      <div className="xl">{revoked ? 'This phone was unpaired' : 'Not paired'}</div>
      <div className="t2 sm">
        {revoked
          ? 'It was revoked on the computer. Pair again with a new code.'
          : 'This phone has no valid pairing for this computer.'}
      </div>
      {onRetry && (
        <button type="button" className="btn lg" onClick={onRetry}>
          <Icon name="refresh" size="s" />
          Try again
        </button>
      )}
      <button type="button" className="btn pri lg" onClick={onPair}>
        Pair again
      </button>
    </div>
  );
}

export function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  if (/Macintosh/.test(ua)) return 'Mac browser';
  if (/Windows/.test(ua)) return 'Windows browser';
  return 'Browser';
}
