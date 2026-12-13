import type { ThemePref } from '@aieditor/shared';
import { Segmented } from '../../design/controls.tsx';
import { HueSlider } from '../../design/HueSlider.tsx';
import { DEFAULT_ACCENT_HUE } from '../../state/accentHue.ts';
import { useApp } from '../../state/app.tsx';

export function ThemeControl() {
  const { theme, setTheme, accentHue, setAccentHue } = useApp();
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
      <HueSlider value={accentHue} defaultValue={DEFAULT_ACCENT_HUE} onChange={setAccentHue} />
    </div>
  );
}
