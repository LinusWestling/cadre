import { ACCOUNT_DELETE_URL, type AccountStatus } from '@aieditor/shared';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Icon } from '../../design/Icon.tsx';
import { SettingsRow } from '../../design/layout.tsx';
import { ConfirmModal } from '../../design/Modal.tsx';
import { useSubscription } from '../../domains/account/data.ts';
import type { AccountFlow } from '../../domains/account/flow.ts';
import { type AccountButton, type AccountRow, accountNews } from '../../domains/account/logic.ts';
import { signOutCosts } from '../../domains/account/subscriptionLogic.ts';
import { copyText } from '../../domains/CopyButton.tsx';
import { AccountSubscription } from './AccountSubscription.tsx';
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
  const subscription = useSubscription();
  const number = 'number' in status ? status.number : undefined;
  const url = status.state === 'waiting' ? status.url : undefined;
  /** The sign-in that the question is about. */
  const [asking, setAsking] = useState<number>();
  /** The link that is in the clipboard. */
  const [copiedUrl, setCopiedUrl] = useState<string>();
  const copied = copiedUrl !== undefined && copiedUrl === url;
  useEffect(() => {
    if (!copiedUrl) return;
    const timer = setTimeout(() => setCopiedUrl(undefined), 1500);
    return () => clearTimeout(timer);
  }, [copiedUrl]);
  const [copy] = useAction(async () => {
    if (url && (await copyText(url))) setCopiedUrl(url);
  });
  const [openDelete, opening] = useAction(async () => {
    if (!(await flow.openPage(ACCOUNT_DELETE_URL)))
      throw new Error('The page didn’t open. Nothing was deleted. Try again.');
  });

  const signsOut = row.buttons.some(({ does }) => does === 'askSignOut');
  const signingOut = flow.here().busy === 'signOut';
  // The question goes with what it was about: signed out, here, in another window or by the service.
  if (asking !== undefined && (asking !== number || !signsOut)) setAsking(undefined);

  // A button that is replaced takes the keyboard with it. Then the row has it, and Tab goes on from there.
  const surface = useRef<HTMLDivElement>(null);
  const inside = useRef(false);
  const busy = row.buttons.some((button) => button.busy);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each of these can take away the button in focus.
  useLayoutEffect(() => {
    if (!inside.current || busy || asking !== undefined) return;
    const { activeElement } = document;
    if (!activeElement || activeElement === document.body) surface.current?.focus({ preventScroll: true });
  }, [row.title, busy, asking]);

  const press = (does: AccountButton['does']) => {
    if (does === 'askSignOut') setAsking(number);
    else if (does === 'copy') void copy();
    else if (does === 'signIn' || does === 'check') void flow[does]();
    else if (number !== undefined) void flow[does](number);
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
      {status.state === 'in' && <AccountSubscription here={subscription} />}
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
      {asking !== undefined && (
        <ConfirmModal
          // This section scrolls. The question covers the whole window.
          origin={null}
          {...(signOutCosts(subscription.sub)
            ? {
                title: 'Sign out?',
                body: 'Phones can’t reach this computer with Connect until you sign in again. Your subscription goes on.',
              }
            : navigator.onLine
              ? { title: 'Sign out on this computer?', body: 'Your chats and paired phones stay.' }
              : {
                  title: 'Sign out while offline?',
                  body: 'This computer stays in your list until you remove it on the website.',
                })}
          confirmLabel={signingOut ? 'Signing out…' : 'Sign out'}
          busy={signingOut}
          onConfirm={() => void flow.signOut(asking)}
          onCancel={() => setAsking(undefined)}
          testId="account-sign-out"
        />
      )}
    </div>
  );
}
