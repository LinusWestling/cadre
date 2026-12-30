import type { ConnectorCheck } from '@aieditor/shared';
import type { CheckState } from './data.ts';

export function connectorHealth(enabled: boolean, check?: CheckState) {
  if (!enabled) return { label: 'Off', tone: 'idle' } as const;
  if (!check) return { label: 'Not verified', tone: 'idle' } as const;
  if (check === 'testing') return { label: 'Testing…', tone: 'run' } as const;
  if (check.ok) {
    if (check.tools === null) return { label: 'Connected', tone: 'ok' } as const;
    const count = check.tools.length;
    return { label: `Connected · ${count} ${count === 1 ? 'tool' : 'tools'}`, tone: 'ok' } as const;
  }
  if (check.kind === 'sign_in') return { label: 'Sign-in needed', tone: 'warn' } as const;
  return { label: 'Connection failed', tone: 'warn' } as const;
}

/** A failed sign-in probe on an uncredentialed HTTP server can be resolved by the agent's CLI. */
export function canSaveConnector(
  check: ConnectorCheck | null | undefined,
  remote: boolean,
  hasKeys: boolean,
): boolean {
  return !!check && (check.ok || (check.kind === 'sign_in' && remote && !hasKeys));
}
