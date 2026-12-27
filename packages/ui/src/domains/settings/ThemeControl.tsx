import type { ThemePref } from '@aieditor/shared';
import { Segmented } from '../../design/controls.tsx';
import { HueSlider } from '../../design/HueSlider.tsx';
import { Icon } from '../../design/Icon.tsx';
import { SettingsGroup } from '../../design/layout.tsx';
import { DEFAULT_ACCENT_HUE } from '../../state/accentHue.ts';
import { useApp } from '../../state/app.tsx';

export function ThemeControl({ grouped = false }: { grouped?: boolean }) {
  const { theme, setTheme, accentHue, setAccentHue, accentOff, setAccentOff } = useApp();
  const row = grouped ? 'settings-row' : 'row gap-2';
  const themeRow = (
    <div className={row}>
      <div className="grow">
        <span className="sm">{grouped ? 'Color scheme' : 'Theme'}</span>
        {grouped && <div className="t2 sm">System follows your computer.</div>}
      </div>
      <Segmented<ThemePref>
        value={theme}
        onChange={setTheme}
        ariaLabel="Theme"
        options={[
          { value: 'system', label: 'System' },
          { value: 'dark', label: 'Dark' },
          { value: 'light', label: 'Light' },
        ]}
      />
    </div>
  );
  const accentRow = (
    <div className={row}>
      <div className="grow">
        <span className="sm">Accent colour</span>
        {grouped && <div className="t2 sm">Used for focus and selection.</div>}
      </div>
      <Segmented<'on' | 'off'>
        value={accentOff ? 'off' : 'on'}
        onChange={(v) => setAccentOff(v === 'off')}
        ariaLabel="Accent colour"
        testId="accent-mode"
        options={[
          { value: 'on', label: 'Colour' },
          { value: 'off', label: 'No accent' },
        ]}
      />
    </div>
  );
  const slider = !accentOff && (
    <HueSlider value={accentHue} defaultValue={DEFAULT_ACCENT_HUE} onChange={setAccentHue} />
  );

  if (!grouped)
    return (
      <div className="stack">
        {themeRow}
        {accentRow}
        {slider}
      </div>
    );
  return (
    <>
      <SettingsGroup title="Theme">{themeRow}</SettingsGroup>
      <SettingsGroup title="Accent">
        {accentRow}
        {slider && <div className="settings-block">{slider}</div>}
      </SettingsGroup>
      <SettingsGroup title="Preview">
        <div className="settings-block" aria-hidden="true">
          <div className="theme-scene" key={theme}>
            <div>
              <b>
                <Icon name="folder" /> Project
              </b>
              <span>
                <Icon name="agent" /> Session
              </span>
              <i />
              <i />
            </div>
            <div>
              <b>
                <Icon name="branch" /> Code review
              </b>
              <i />
              <i />
              <span>
                <Icon name="check" /> Reviewed
              </span>
            </div>
          </div>
        </div>
      </SettingsGroup>
    </>
  );
}
