import { ACCOUNT_DELETE_URL, type AccountStatus } from '@aieditor/shared';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Icon } from '../../design/Icon.tsx';
import { SettingsRow } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import type { AccountFlow } from '../../domains/account/flow.ts';
import { type AccountButton, type AccountRow, accountNews } from '../../domains/account/logic.ts';
import { copyText } from '../../domains/CopyButton.tsx';
import './account.css';

/** The optional account: one row that says where things stand, and what can be done about it. */
export function AccountSettings({
  status,
  row,
  flow,
}: {
  status: AccountStatus;
  row: AccountRow;
  flow: AccountFlow;
}) {
  const [asking, setAsking] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const [copy] = useAction(async () => {
    if (status.state === 'waiting' && (await copyText(status.url))) setCopied(true);
  });
  const [openDelete, opening] = useAction(async () => {
    if (!(await flow.openPage(ACCOUNT_DELETE_URL)))
      throw new Error('The page didn’t open. Nothing was deleted. Try again.');
  });

  const signsOut = row.buttons.some(({ does }) => does === 'askSignOut');
  const signingOut = flow.here().busy === 'signOut';
  // The question goes with what it was about: signed out, here or by the service.
  if (asking && !signsOut) setAsking(false);

  // A button that is replaced takes the keyboard with it. Then the row has it, and Tab goes on from there.
  const surface = useRef<HTMLDivElement>(null);
  const inside = useRef(false);
  const busy = row.buttons.some((button) => button.busy);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each of these can take away the button in focus.
  useLayoutEffect(() => {
    if (!inside.current || busy || asking) return;
    const { activeElement } = document;
    if (!activeElement || activeElement === document.body) surface.current?.focus({ preventScroll: true });
  }, [row.title, busy, asking]);

  const press = (does: AccountButton['does']) => {
    if (does === 'askSignOut') setAsking(true);
    else if (does === 'copy') void copy();
    else void flow[does]();
  };
  return (
    <div
      className="stack gap-3"
      onFocus={() => {
        inside.current = true;
      }}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) inside.current = false;
      }}
    >
      <p className="vh" role="status">
        {accountNews(row)}
      </p>
      <p className="vh" role="status">
        {copied && 'Copied'}
      </p>
      <div className="settings-surface account-surface" ref={surface} tabIndex={-1} data-testid="account-row">
        <SettingsRow
          label={
            row.address ? (
              <bdi className="ell account-address" title={row.title}>
                {row.title}
              </bdi>
            ) : (
              <span className={row.warn ? 'warn-t' : undefined}>{row.title}</span>
            )
          }
          hint={row.hint}
        >
          <span className="account-actions">
            {row.buttons.map(({ does, label, ghost, busy }) => (
              <button
                type="button"
                key={does}
                className={ghost ? 'btn ghost' : 'btn'}
                disabled={busy}
                aria-busy={busy}
                onClick={() => press(does)}
              >
                {does === 'copy' && copied ? 'Copied' : label}
              </button>
            ))}
          </span>
        </SettingsRow>
      </div>
      {status.state === 'in' && (
        <div>
          <button
            type="button"
            className="btn ghost bad-t"
            disabled={opening}
            aria-busy={opening}
            onClick={() => void openDelete()}
          >
            Delete account
            <Icon name="ext" size="s" />
          </button>
        </div>
      )}
      {asking && (
        <ConfirmModal
          {...(navigator.onLine
            ? { title: 'Sign out on this computer?', body: 'Your chats and paired phones stay.' }
            : {
                title: 'Sign out while offline?',
                body: 'This computer stays in your list until you remove it on the website.',
              })}
          confirmLabel={signingOut ? 'Signing out…' : 'Sign out'}
          busy={signingOut}
          onConfirm={() => void flow.signOut()}
          onCancel={() => setAsking(false)}
          testId="account-sign-out"
        />
      )}
    </div>
  );
}
