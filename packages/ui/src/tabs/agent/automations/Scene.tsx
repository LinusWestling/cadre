import type { ComponentProps, ReactNode, Ref } from 'react';
import { useApp } from '../../../state/app.tsx';
import { appearanceStyle } from '../../../state/appearance.ts';

/** Holds what is drawn over the horizon. The opening is dark in every theme, in the user's own accent. */
export function SceneLayer({ ref, children }: { ref: Ref<HTMLDivElement>; children?: ReactNode }) {
  const { appearance } = useApp();
  return (
    <div
      ref={ref}
      className="appearance-sample auto-scene-layer"
      data-theme="dark"
      data-accent={appearance.off ? 'none' : undefined}
      style={appearanceStyle(appearance) as ComponentProps<'div'>['style']}
    >
      {children}
    </div>
  );
}
