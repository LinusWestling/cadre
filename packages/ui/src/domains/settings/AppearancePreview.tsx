import { type CSSProperties, useState } from 'react';
import { Segmented } from '../../design/controls.tsx';
import { useMedia } from '../../design/hooks/useMedia.ts';
import { Icon } from '../../design/Icon.tsx';
import { type Appearance, appearanceStyle, type Skin } from '../../state/appearance.ts';

export const styles: Record<Skin, [string, string, string]> = {
  frost: ['Frost', 'Blur', 'Soft panels over a mountain landscape.'],
  liquid: ['Liquid glass', 'Transparency', 'Rounded controls with bright, translucent edges.'],
  opaque: ['Opaque', 'Panel contrast', 'Solid surfaces and crisp dividers.'],
  pixels: ['Pixels', 'Shadow depth', 'Square corners, stepped shadows and monospace type.'],
  paper: ['Paper', 'Rule visibility', 'Ruled pages, serif text and stacked sheets.'],
  neon: ['Neon', 'Glow radius', 'Light outlines the selection and message field.'],
  clay: ['Clay', 'Relief', 'Raised buttons and recessed panels.'],
  blueprint: ['Blueprint', 'Grid visibility', 'Drafting grid, corner marks and technical labels.'],
};

function scope(value: Appearance, dark: boolean) {
  return {
    'data-theme': value.theme === 'system' ? (dark ? 'dark' : 'light') : value.theme,
    'data-skin': value.skin,
    'data-base': value.base,
    'data-accent': value.off ? 'none' : undefined,
    'data-density': value.compact ? 'compact' : 'roomy',
    style: appearanceStyle(value) as CSSProperties,
  };
}

export function Thumbnail({ value }: { value: Appearance }) {
  const dark = useMedia('(prefers-color-scheme: dark)');
  return (
    <span aria-hidden="true" className="appearance-sample look-thumb" {...scope(value, dark)}>
      <span className="appearance-pane">
        <i />
        <i />
        <i />
      </span>
    </span>
  );
}

function FileRow() {
  return (
    <div className="look-file row">
      <Icon name="file" size="s" />
      ThemeControl.tsx
      <span className="sp" />
      <span>+18</span>
      <span>−4</span>
    </div>
  );
}

export function AppearancePreview({
  value,
  components = false,
}: {
  value: Appearance;
  components?: boolean;
}) {
  const dark = useMedia('(prefers-color-scheme: dark)');
  const [tab, setTab] = useState<'agent' | 'review' | 'preview'>('agent');
  return (
    <div className="appearance-sample look-scene" {...scope(value, dark)}>
      <div className="appearance-pane">
        {components ? (
          <div className="row">
            <Icon name="agent" />
            <strong>Session</strong>
            <span className="sp" />
            <span className="look-chip">Agent</span>
          </div>
        ) : (
          <Segmented
            value={tab}
            onChange={setTab}
            ariaLabel="Preview workspace"
            options={[
              { value: 'agent', label: 'Agent' },
              { value: 'review', label: 'Code review' },
              { value: 'preview', label: 'Preview' },
            ]}
          />
        )}
        <div className="look-workspace">
          {!components && (
            <div className="look-sidebar">
              <strong>Sessions</strong>
              <div className="look-picked">
                <Icon name="check" size="s" />
                Theme presets
              </div>
              <span>Review shortcuts</span>
              <span>Fix tab order</span>
            </div>
          )}
          <div className="look-chat">
            {components ? (
              <div className="look-picked">
                <Icon name="check" size="s" />
                Theme presets
              </div>
            ) : (
              <strong>Theme presets</strong>
            )}
            {!components && tab === 'agent' && (
              <>
                <span className="look-message">Add a preview to the theme picker.</span>
                <span>Now you can try each skin before applying it.</span>
              </>
            )}
            {components || tab !== 'preview' ? (
              <FileRow />
            ) : (
              <div className="look-picked">
                <Icon name="check" />
                Use custom colour
              </div>
            )}
            {!components && tab === 'review' ? (
              <div className="look-code mono">
                <div>− &lt;ThemeList /&gt;</div>
                <div>+ &lt;SkinPicker /&gt;</div>
                <div>+ &lt;LivePreview /&gt;</div>
              </div>
            ) : (
              <div className="appearance-composer">
                Message the agent…
                <div className="row">
                  <Icon name="plus" /> Codex
                  <span className="sp" />
                  <span className="look-send">
                    <Icon name="send" />
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
