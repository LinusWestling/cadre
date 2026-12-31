import { useRef, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Segmented } from '../../design/controls.tsx';
import { Icon } from '../../design/Icon.tsx';
import { useApp } from '../../state/app.tsx';
import { type AppearancePatch, skins } from '../../state/appearance.ts';
import { styles, Thumbnail } from './AppearancePreview.tsx';
import { type LookPatch, lookChange, surpriseLook } from './quickLook.ts';
import { AccentSwatches, hues } from './ThemeControl.tsx';
import './appearance.css';

/** The profile menu's look controls. A click changes the app at once; Undo takes back the last one. */
export function QuickAppearance({ onMore }: { onMore: () => void }) {
  const { appearance, commitAppearance } = useApp();
  const [undo, setUndo] = useState<LookPatch | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [commit] = useAction(async (patch: LookPatch, back: LookPatch | null) => {
    try {
      await commitAppearance(patch);
    } catch {
      throw new Error('Could not save appearance. Please try again.');
    }
    setUndo(back);
  });
  const edit = (patch: AppearancePatch) => {
    const change = lookChange(appearance, patch);
    if (change) void commit(change.next, change.undo);
  };
  return (
    <div className="look look-now" data-testid="quick-appearance" ref={root}>
      <div className="look-label">
        <b>Appearance</b>
        {undo && (
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => {
              // The button goes away with the undo: keep keyboard focus in the menu.
              root.current?.querySelector<HTMLElement>('.seg button')?.focus();
              void commit(undo, null);
            }}
          >
            Undo
          </button>
        )}
      </div>
      <Segmented
        ariaLabel="Theme"
        value={appearance.theme}
        onChange={(theme) => edit({ theme })}
        options={[
          { value: 'system', label: 'System' },
          { value: 'dark', label: 'Dark' },
          { value: 'light', label: 'Light' },
        ]}
      />
      <AccentSwatches value={appearance} edit={edit} />
      <div className="look-options">
        {skins.map((skin) => (
          <button
            type="button"
            className="bare"
            key={skin}
            title={styles[skin][2]}
            onClick={() => edit({ skin })}
            aria-pressed={appearance.skin === skin}
          >
            <Thumbnail value={{ ...appearance, skin }} />
            <span>{styles[skin][0]}</span>
          </button>
        ))}
      </div>
      <div className="look-label">
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => edit(surpriseLook(appearance, Object.values(hues)))}
        >
          <Icon name="shuffle" size="s" />
          Surprise me
        </button>
        <button type="button" className="btn ghost sm" onClick={onMore}>
          Open in Settings
          <Icon name="cr" size="s" />
        </button>
      </div>
    </div>
  );
}
