import type { Connector, ConnectorCheck } from '@aieditor/shared';
import type { CheckState } from './data.ts';

/** What a row says about a server. Nothing when it has not been used or checked since the app started. */
export function connectorHealth(c: Pick<Connector, 'enabled' | 'keyRejected'>, check?: CheckState) {
  if (!c.enabled) return { label: 'Off', tone: 'idle' } as const;
  if (c.keyRejected) return { label: 'Key rejected', tone: 'warn' } as const;
  if (!check) return;
  if (check === 'testing') return { label: 'Connecting', tone: 'run' } as const;
  if (check.ok) return { label: 'Connected', tone: 'ok' } as const;
  if (check.kind === 'sign_in') return { label: 'Sign-in needed', tone: 'warn' } as const;
  return { label: 'Check failed', tone: 'err' } as const;
}

/** A failed sign-in probe on an uncredentialed HTTP server can be resolved by the agent's CLI. */
export function canSaveConnector(
  check: ConnectorCheck | null | undefined,
  remote: boolean,
  hasKeys: boolean,
): check is ConnectorCheck {
  return !!check && (check.ok || (check.kind === 'sign_in' && remote && !hasKeys));
}
