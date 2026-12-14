import type { ThemePref } from '@aieditor/shared';
import { Segmented } from '../../design/controls.tsx';
import { HueSlider } from '../../design/HueSlider.tsx';
import { DEFAULT_ACCENT_HUE } from '../../state/accentHue.ts';
import { useApp } from '../../state/app.tsx';

export function ThemeControl() {
  const { theme, setTheme, accentHue, setAccentHue, accentOff, setAccentOff } = useApp();
  return (
    <div className="stack">
      <div className="row gap-2">
        <span className="sm grow">Theme</span>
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
      <div className="row gap-2">
        <span className="sm grow">Accent colour</span>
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
      {!accentOff && (
        <HueSlider value={accentHue} defaultValue={DEFAULT_ACCENT_HUE} onChange={setAccentHue} />
      )}
    </div>
  );
}
