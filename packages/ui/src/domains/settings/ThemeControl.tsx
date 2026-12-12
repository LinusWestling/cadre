import type { ThemePref } from '@aieditor/shared';
import { Segmented } from '../../design/controls.tsx';
import { useApp } from '../../state/app.tsx';

export function ThemeControl() {
  const { theme, setTheme } = useApp();
  return (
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
  );
}
