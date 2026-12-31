import { type ReactNode, useState } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { Sheet } from '../../design/Sheet.tsx';
import { useAgents } from '../../domains/agents/data.ts';
import { useUsage } from '../../domains/usage/data.ts';
import { ACCOUNT_MENU, type AccountEntry, usageHeadline } from './logic.ts';
import type { PhoneNav } from './nav.ts';
import { SheetRow, UsageSheet } from './sheets.tsx';

/**
 * The account icon of the chats header and of Plan's header. Both open the same menu, so neither header has a
 * second "more" control.
 */
export function AccountButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="pround" onClick={onClick} aria-label="Account" data-testid="ph-me">
      <Icon name="user" size="l" />
    </button>
  );
}

/**
 * The account menu and the one trigger that opens it (`onAccount`), for the chats page and for Plan. Usage opens
 * its sheet; Settings and Appearance open the Settings page on their pane.
 */
export function useAccountMenu(nav: PhoneNav): { onAccount: () => void; accountMenu: ReactNode } {
  const [open, setOpen] = useState<'menu' | 'usage' | null>(null);
  return {
    onAccount: () => setOpen('menu'),
    accountMenu:
      open === 'usage' ? (
        <AccountUsage onClose={() => setOpen(null)} />
      ) : open === 'menu' ? (
        <AccountSheet nav={nav} onUsage={() => setOpen('usage')} onClose={() => setOpen(null)} />
      ) : null,
  };
}

function AccountSheet({
  nav,
  onUsage,
  onClose,
}: {
  nav: PhoneNav;
  onUsage: () => void;
  onClose: () => void;
}) {
  const { usage, settings } = useUsage();
  const head = usageHeadline(usage, settings?.usageWarnPct ?? 90);
  const go = (id: AccountEntry) => {
    onClose();
    if (id === 'usage') onUsage();
    else nav.profile(id === 'appearance' ? 'appearance' : 'account');
  };
  return (
    <Sheet title="Account" onClose={onClose} gap="2px" testId="ph-account-menu">
      {ACCOUNT_MENU.map((entry) => (
        <SheetRow
          key={entry.id}
          icon={entry.icon}
          title={entry.title}
          onClick={() => go(entry.id)}
          testId={`ph-account-${entry.id}`}
          end={
            <>
              {entry.id === 'usage' && head.pct !== null && (
                <span className={`psheet-n ${head.tone}`} data-testid="ph-usage-row">
                  {head.pct}%
                </span>
              )}
              <Icon name="cr" size="s" />
            </>
          }
        />
      ))}
    </Sheet>
  );
}

function AccountUsage({ onClose }: { onClose: () => void }) {
  const { usage, settings } = useUsage();
  const { agents } = useAgents();
  return (
    <UsageSheet usage={usage} agents={agents} warnPct={settings?.usageWarnPct ?? 90} onClose={onClose} />
  );
}
