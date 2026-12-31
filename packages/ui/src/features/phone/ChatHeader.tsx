import type { ReactNode } from 'react';
import { Icon } from '../../design/Icon.tsx';
import { AccountButton } from './AccountMenu.tsx';

/**
 * The chats page's header: the project selector on the left, then Plan and the account menu. It has no heading
 * of its own and no second menu: the account icon is the only menu here.
 */
export function ChatHeader({
  scope,
  onScope,
  onPlan,
  onAccount,
}: {
  /** What the selector says: "All" until a project is picked. */
  scope: string;
  onScope: () => void;
  onPlan: () => void;
  onAccount: () => void;
}) {
  return (
    <header className="phome-h">
      <div className="navrow">
        <button
          type="button"
          className="prepo scope"
          onClick={onScope}
          aria-label={`Show chats from: ${scope}. Change it`}
          data-testid="ph-repo"
        >
          <span className="ell">{scope}</span>
          <Icon name="cd" size="s" />
        </button>
        <button
          type="button"
          className="pround swapMode"
          onClick={onPlan}
          aria-label="Plan"
          data-testid="ph-plan"
        >
          <Icon name="notes" size="l" />
        </button>
        <AccountButton onClick={onAccount} />
      </div>
    </header>
  );
}

export function PlanHeader({
  picker,
  onChat,
  onAccount,
}: {
  picker: ReactNode;
  onChat: () => void;
  onAccount: () => void;
}) {
  return (
    <header className="phome-h">
      <div className="navrow">
        {picker}
        <button className="pround swapMode" type="button" aria-label="Chats" onClick={onChat}>
          <Icon name="chat" size="l" />
        </button>
        <AccountButton onClick={onAccount} />
      </div>
    </header>
  );
}
