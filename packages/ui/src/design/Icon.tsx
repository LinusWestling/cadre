import type { ProviderId } from '@aieditor/shared';
import { ICONS } from './icons.ts';

/** Wireframe icon set. `size`: s = 14px, default 16px, l = 20px. */
export function Icon({ name, size }: { name: string; size?: 's' | 'l' }) {
  return (
    <svg
      className={`i${size ? ` ${size}` : ''}`}
      viewBox="0 0 24 24"
      aria-hidden="true"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: static, trusted icon paths from design/icons.ts
      dangerouslySetInnerHTML={{ __html: ICONS[name] ?? '' }}
    />
  );
}

const hues = {
  claude: 'cl',
  codex: 'cx',
  gemini: 'gm',
  kimi: 'km',
  minimax: 'mx',
  grok: 'gr',
  muse: 'mu',
  copilot: 'gh',
  mistral: 'mi',
} as const;
export const providerHue = (provider: ProviderId) => hues[provider];
export const providerVar = (provider: ProviderId) => `var(--p-${providerHue(provider)})`;

/** Provider monogram with its hue. */
export function Avatar({ provider, size }: { provider: ProviderId; size?: 's' | 'l' | 'xl' }) {
  const cls = providerHue(provider);
  const mono = {
    claude: 'CC',
    codex: 'Cx',
    gemini: 'Gm',
    kimi: 'Km',
    minimax: 'Mx',
    grok: 'Gr',
    muse: 'Mu',
    copilot: 'Gh',
    mistral: 'Mi',
  }[provider];
  return <span className={`av ${cls}${size ? ` ${size}` : ''}`}>{mono}</span>;
}
