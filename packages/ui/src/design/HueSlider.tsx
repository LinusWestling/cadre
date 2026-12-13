import { type CSSProperties, useId } from 'react';

interface HueSliderProps {
  value: number;
  defaultValue: number;
  onChange: (hue: number) => void;
  label?: string;
}

export function HueSlider({ value, defaultValue, onChange, label = 'Accent hue' }: HueSliderProps) {
  const id = useId();
  return (
    <div className="hue">
      <div className="row">
        <label className="sm grow" htmlFor={id}>
          {label}
        </label>
        <output className="t3 xs mono" htmlFor={id}>
          {value}°
        </output>
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => onChange(defaultValue)}
          disabled={value === defaultValue}
          aria-label="Reset accent hue"
        >
          Reset
        </button>
      </div>
      <input
        id={id}
        type="range"
        min="0"
        max="360"
        step="1"
        value={value}
        onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
        aria-valuetext={`${value} degrees`}
        style={{ '--hue': value } as CSSProperties}
      />
    </div>
  );
}
