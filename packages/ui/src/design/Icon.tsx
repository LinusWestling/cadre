import type { ProviderId } from '@aieditor/shared';
import { useId } from 'react';
import { ICONS } from './icons.ts';
import { LOGOS } from './logos.ts';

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
  mistral: 'mv',
} as const;
export const providerHue = (provider: ProviderId) => hues[provider];
export const providerVar = (provider: ProviderId) => `var(--p-${providerHue(provider)})`;

/** The agent's logo, or our own mark for Kimi, who has none here. Decorative: the name stands beside it. */
export function Avatar({ provider, size }: { provider: ProviderId; size?: 's' | 'l' | 'xl' }) {
  const id = useId();
  const logo = LOGOS[provider];
  const cls = `av ${providerHue(provider)}${size ? ` ${size}` : ''}`;
  if (!logo)
    return (
      <span className={cls} aria-hidden="true">
        Km
      </span>
    );
  return (
    <svg
      className={`${cls} logo`}
      viewBox="0 0 24 24"
      aria-hidden="true"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: static, trusted paths from design/logos.ts
      dangerouslySetInnerHTML={{ __html: logo.replaceAll('GRADIENT', id) }}
    />
  );
}
