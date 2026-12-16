import { Icon } from '../../design/Icon.tsx';

/** The back button at the start of a phone page header (`.phd`). */
export function BackButton({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" className="pround quiet" onClick={onBack} aria-label="Back">
      <Icon name="cl" size="l" />
    </button>
  );
}
