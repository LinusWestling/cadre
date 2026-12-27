import { Icon } from './Icon.tsx';

/** Both devices show the same open link until pairing has been confirmed. */
export function PairBridge({ paired = false }: { paired?: boolean }) {
  return (
    <div aria-hidden="true" className={paired ? 'pair-bridge paired' : 'pair-bridge'}>
      <Icon name="monitor" size="l" />
      <i />
      <span>
        <Icon name={paired ? 'check' : 'shield'} />
      </span>
      <i />
      <Icon name="phone" size="l" />
    </div>
  );
}
