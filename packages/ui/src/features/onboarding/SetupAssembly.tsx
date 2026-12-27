import { Icon } from '../../design/Icon.tsx';

/** Decorative workspace pieces reflect only confirmed setup progress. */
export function SetupAssembly({ stage }: { stage: 'example' | 'project' | 'ready' }) {
  return (
    <div className={`setup-assembly setup-assembly-${stage}`} aria-hidden="true">
      <span>
        <Icon name="folder" size="l" />
      </span>
      <span>
        <Icon name="agent" size="l" />
      </span>
      <span>
        <Icon name="branch" size="l" />
      </span>
    </div>
  );
}
