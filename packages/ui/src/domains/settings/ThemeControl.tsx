import { type CSSProperties, useId, useState } from 'react';
import { useAction } from '../../api/action.ts';
import { Segmented } from '../../design/controls.tsx';
import { HueSlider } from '../../design/HueSlider.tsx';
import { Icon } from '../../design/Icon.tsx';
import { useApp } from '../../state/app.tsx';
import { type Appearance, bases, defaults, skins } from '../../state/appearance.ts';
import { AppearancePreview, styles, Thumbnail } from './AppearancePreview.tsx';
import './appearance.css';

const hues = { Coral: 354, Orange: 23, Gold: 46, Mint: 151, Cyan: 179, Blue: 216, Iris: 256, Pink: 318 };
type Edit = (patch: Partial<Appearance>) => void;
type Controls = { value: Appearance; edit: Edit; quick: boolean };

function Colours({ value, edit, quick }: Controls) {
  const swatch = Object.entries(hues).find(([, h]) => h === value.hue)?.[0];
  return (
    <>
      <div className="look-label">
        <b>Colour scheme</b>
        {!quick && (
          <select
            className="in"
            aria-label="Base palette"
            value={value.base}
            onChange={(e) => edit({ base: e.target.value as Appearance['base'] })}
          >
            {bases.map((base) => (
              <option key={base}>{base}</option>
            ))}
          </select>
        )}
      </div>
      <Segmented
        ariaLabel="Theme"
        value={value.theme}
        onChange={(theme) => edit({ theme })}
        options={[
          { value: 'system', label: 'System' },
          { value: 'dark', label: 'Dark' },
          { value: 'light', label: 'Light' },
        ]}
      />
      <div className="look-label">
        <b>Accent</b>
        <span className="t2 sm">{value.off ? 'No accent' : (swatch ?? 'Custom')}</span>
      </div>
      <div className="look-swatches" data-testid="accent-mode">
        {Object.entries(hues).map(([name, hue]) => (
          <button
            type="button"
            className="bare"
            key={name}
            title={name}
            aria-label={name}
            aria-pressed={!value.off && value.hue === hue}
            onClick={() => edit({ hue, off: false })}
          >
            <span style={{ '--swatch': hue } as CSSProperties} />
          </button>
        ))}
        <button
          type="button"
          className="bare"
          title="No accent"
          aria-label="No accent"
          aria-pressed={value.off}
          onClick={() => edit({ off: !value.off })}
        >
          <span className="look-none" />
        </button>
      </div>
      {!quick && (
        <HueSlider
          value={value.hue}
          defaultValue={defaults.hue}
          onChange={(hue) => edit({ hue, off: false })}
        />
      )}
    </>
  );
}

function Material({ value, edit, quick }: Controls) {
  const id = useId();
  const [collection, setCollection] = useState(skins.indexOf(value.skin) < 4 ? 'original' : 'new');
  const choices = quick ? skins : collection === 'original' ? skins.slice(0, 4) : skins.slice(4);
  const level = value.levels[value.skin];
  return (
    <>
      <div className="look-label">
        <b>Skin</b>
        {!quick && (
          <Segmented
            value={collection}
            onChange={setCollection}
            ariaLabel="Skin collection"
            options={[
              { value: 'original', label: 'Original' },
              { value: 'new', label: 'New' },
            ]}
          />
        )}
      </div>
      <div className="look-options">
        {choices.map((skin) => (
          <button
            type="button"
            className="bare"
            key={skin}
            onClick={() => edit({ skin })}
            aria-pressed={value.skin === skin}
          >
            {!quick && <Thumbnail value={{ ...value, skin }} />}
            <span>
              {styles[skin][0]}
              {value.skin === skin && <Icon name="check" size="s" />}
            </span>
          </button>
        ))}
      </div>
      {!quick && (
        <>
          <div className="look-label">
            <label htmlFor={id}>{styles[value.skin][1]}</label>
            <output htmlFor={id} className="sm t2 mono">
              {level}%
            </output>
          </div>
          <input
            id={id}
            className="look-level"
            type="range"
            min="0"
            max="100"
            value={level}
            onChange={(e) =>
              edit({ levels: { ...value.levels, [value.skin]: e.currentTarget.valueAsNumber } })
            }
          />
        </>
      )}
    </>
  );
}

function Gallery({ value, edit }: { value: Appearance; edit: Edit }) {
  const [filter, setFilter] = useState('all');
  const choices = filter === 'all' ? skins : filter === 'original' ? skins.slice(0, 4) : skins.slice(4);
  return (
    <>
      <div className="look-label">
        <Segmented
          ariaLabel="Filter skins"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All' },
            { value: 'original', label: 'Original' },
            { value: 'new', label: 'New' },
          ]}
        />
        <Segmented
          ariaLabel="Gallery theme"
          value={value.theme}
          onChange={(theme) => edit({ theme })}
          options={[
            { value: 'system', label: 'System' },
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ]}
        />
      </div>
      <div className="look-gallery">
        {choices.map((skin) => (
          <div key={skin}>
            <AppearancePreview value={{ ...value, skin }} components />
            <div className="look-label">
              <b>{styles[skin][0]}</b>
              <button
                type="button"
                className="btn sm"
                aria-label={`Customise ${styles[skin][0]}`}
                onClick={() => edit({ skin })}
              >
                Customise
              </button>
            </div>
            <div className="sm t2">{styles[skin][2]}</div>
          </div>
        ))}
      </div>
    </>
  );
}

/** Local drafts never change the active document. The provider owns a save after a menu closes. */
export function ThemeControl({ grouped = false }: { grouped?: boolean }) {
  const { appearance, commitAppearance } = useApp();
  const [patch, setPatch] = useState<Partial<Appearance>>({});
  const [view, setView] = useState(grouped ? 'studio' : 'quick');
  const [before, setBefore] = useState(false);
  const [scene, setScene] = useState('workspace');
  const [result, setResult] = useState<'failed' | 'saved' | null>(null);
  const quick = view === 'quick';
  const value = { ...appearance, ...patch };
  const dirty = JSON.stringify(value) !== JSON.stringify(appearance);
  const edit: Edit = (change) => {
    setPatch((old) => ({ ...old, ...change }));
    setBefore(false);
    setResult(null);
  };
  const [apply, busy] = useAction(async () => {
    try {
      await commitAppearance(patch);
    } catch {
      setResult('failed');
      throw new Error('Could not save appearance. Please try again.');
    }
    setPatch((current) => (current === patch ? {} : current));
    setBefore(false);
    setResult('saved');
  });
  const [revision, setRevision] = useState(0);
  function revert() {
    setPatch({});
    setBefore(false);
    setResult(null);
    setRevision((n) => n + 1);
  }
  const control = { value, edit, quick };
  return (
    <div className={`look${quick ? ' quick' : ''}`} data-testid="appearance">
      <div className="look-label">
        <Segmented
          value={view}
          onChange={setView}
          ariaLabel="Appearance view"
          options={[
            ...(!grouped ? [{ value: 'quick', label: 'Quick' }] : []),
            { value: 'studio', label: 'Studio' },
            { value: 'gallery', label: 'Gallery' },
          ]}
        />
        {view !== 'gallery' && (
          <button type="button" className="btn ghost sm" disabled={busy || !dirty} onClick={revert}>
            Revert
          </button>
        )}
      </div>
      {view === 'gallery' ? (
        <Gallery
          value={value}
          edit={(change) => {
            edit(change);
            if (change.skin) setView('studio');
          }}
        />
      ) : (
        <div className="look-grid">
          {!quick && (
            <div className="look-preview">
              <div className="look-label">
                <Segmented
                  ariaLabel="Preview content"
                  value={scene}
                  onChange={setScene}
                  options={[
                    { value: 'workspace', label: 'Workspace' },
                    { value: 'parts', label: 'Components' },
                  ]}
                />
                <Segmented
                  ariaLabel="Compare appearance"
                  value={before ? 'before' : 'after'}
                  onChange={(v) => setBefore(v === 'before')}
                  options={[
                    { value: 'before', label: 'Before' },
                    { value: 'after', label: 'After' },
                  ]}
                />
              </div>
              <AppearancePreview value={before ? appearance : value} components={scene === 'parts'} />
              <div className="look-caption">
                <b>{styles[(before ? appearance : value).skin][0]}</b>{' '}
                {styles[(before ? appearance : value).skin][2]}
              </div>
            </div>
          )}
          <div className="look-controls">
            {quick && <Thumbnail value={value} />}
            <Material key={revision} {...control} />
            <Colours {...control} />
            {!quick && (
              <div className="look-label">
                <b>Spacing</b>
                <Segmented
                  value={value.compact ? 'compact' : 'roomy'}
                  onChange={(v) => edit({ compact: v === 'compact' })}
                  ariaLabel="Spacing"
                  options={[
                    { value: 'roomy', label: 'Roomy' },
                    { value: 'compact', label: 'Compact' },
                  ]}
                />
              </div>
            )}
            <button
              type="button"
              className="btn pri block lg"
              data-testid="apply-appearance"
              onClick={() => void apply()}
              disabled={busy || !dirty}
              aria-busy={busy}
              aria-live="polite"
            >
              {busy
                ? 'Saving…'
                : result === 'failed'
                  ? 'Retry save'
                  : !dirty && result === 'saved'
                    ? 'Saved'
                    : 'Apply appearance'}
            </button>
            {!quick && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  edit(defaults);
                  setRevision((n) => n + 1);
                }}
              >
                Restore defaults
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
