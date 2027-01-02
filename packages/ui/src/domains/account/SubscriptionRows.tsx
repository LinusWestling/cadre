import type { AccountSubscription, WaitingPhone } from '@aieditor/shared';
import { useState } from 'react';
import { useAction } from '../../api/action.ts';
import { SettingsRow } from '../../design/layout.tsx';
import { useApp } from '../../state/app.tsx';
import { copyText } from '../CopyButton.tsx';
import type { SubscriptionHere } from './data.ts';
import { accountFlow } from './flow.ts';
import { ReplaceDevice } from './ReplaceDevice.tsx';
import { mustReplace, type SubscriptionButton, type SubscriptionRow } from './subscriptionLogic.ts';

/** What each button about the subscription does, wherever it stands. `free`: pick another way to reach this computer. */
export function useSubscriptionActions({ flow, sub, status, unopened }: SubscriptionHere, free?: () => void) {
  const { api, toast } = useApp();
  /** All places are taken. `{}`: for this computer. */
  const [replacing, setReplacing] = useState<{ phone?: WaitingPhone | undefined }>();
  const [pressed, setPressed] = useState<string>();
  const [run, busy] = useAction(async ({ does }: SubscriptionButton, { phone }: SubscriptionRow) => {
    switch (does) {
      case 'subscribe':
      case 'again':
        return flow.begin();
      case 'cancel':
        return flow.cancel();
      case 'copy': {
        const link = unopened ?? (status?.state === 'waiting' ? status.url : undefined);
        if (link && (await copyText(link))) toast('Copied');
        return;
      }
      case 'check':
        await flow.check();
        return;
      case 'switch':
        return status?.state === 'in' ? accountFlow(api).switchAccount(status.number) : undefined;
      case 'free':
        return free?.();
      case 'use': {
        const taken = (now: AccountSubscription | null | undefined) => !!now && mustReplace(now, phone);
        // Somebody else can have taken the last place meanwhile.
        if (
          taken(sub) ||
          taken(await api.call('account.devices.add', phone ? { deviceId: phone.deviceId } : {}))
        )
          setReplacing({ phone });
        return;
      }
      default:
        return flow.page(does);
    }
  });
  const press = (button: SubscriptionButton, row: SubscriptionRow) => {
    setPressed(`${row.id} ${button.does}`);
    void run(button, row);
  };
  return {
    press,
    busy,
    working: (button: SubscriptionButton, row: SubscriptionRow) =>
      busy && pressed === `${row.id} ${button.does}`,
    dialog: sub && replacing && (
      <ReplaceDevice sub={sub} phone={replacing.phone} onClose={() => setReplacing(undefined)} />
    ),
  };
}

const BUSY: Partial<Record<SubscriptionButton['does'], string>> = {
  subscribe: 'Opening…',
  again: 'Opening…',
  check: 'Checking…',
};

export function SubscriptionRows({
  rows,
  here,
  onFree,
}: {
  rows: SubscriptionRow[];
  here: SubscriptionHere;
  onFree?: () => void;
}) {
  const { press, busy, working, dialog } = useSubscriptionActions(here, onFree);
  return (
    <>
      {rows.map((row) => (
        <SettingsRow
          key={row.id}
          testId={`subscription-${row.id}`}
          label={<span className={row.warn ? 'warn-t' : undefined}>{row.title}</span>}
          hint={row.hint}
        >
          {row.buttons.map((button) => (
            <button
              type="button"
              key={button.does}
              className={`btn sm${button.tone ? ` ${button.tone}` : ''}`}
              disabled={busy}
              aria-busy={working(button, row)}
              onClick={() => press(button, row)}
            >
              {(working(button, row) && BUSY[button.does]) || button.label}
            </button>
          ))}
        </SettingsRow>
      ))}
      {dialog}
    </>
  );
}
