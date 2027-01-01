import {
  type AgentBackendInfo,
  type BackendId,
  HARNESSES,
  PROVIDERS,
  type ProviderId,
} from '@aieditor/shared';
import { connectState } from '../../domains/agents/connectLogic.ts';

/** One of the two ways to run an agent: the account with its plan, or an API key. */
export interface Way {
  kind: 'account' | 'api-key';
  /** The CLI behind it. Absent: the provider does not offer this way. */
  backend?: BackendId;
  info?: AgentBackendInfo | undefined;
  /** Agents run on it now. */
  active: boolean;
  text: string;
  /** What there is to do about it. `connect` is an install or a sign-in, whichever the CLI needs. */
  action?: 'connect' | 'add-key';
  /** There is a key to remove. */
  removable?: boolean;
  refused?: boolean;
}

const onKey = (info: AgentBackendInfo | undefined) =>
  !!info?.installed && info.login.status === 'signed-in' && info.login.method === 'api-key';

/** Claude and Gemini have a CLI for each way. The others have one CLI that takes both. */
export function backendsOf(provider: ProviderId): { account: BackendId; key: BackendId | undefined } {
  const ids = PROVIDERS[provider].backends;
  const key = ids.find((id) => HARNESSES[id].apiKey);
  return { account: ids.find((id) => id !== key) ?? ids[0]!, key };
}

function accountWay(backend: BackendId, info: AgentBackendInfo | undefined): Way {
  const way = { kind: 'account', backend, info, active: false } as const;
  // One CLI for both runs on the key. Claude's own sign-in can be an API account, and is still its own.
  if (HARNESSES[backend].apiKey && onKey(info)) return { ...way, text: 'Not in use' };
  const connect = { ...way, action: 'connect' } as const;
  switch (info ? connectState(info) : 'unchecked') {
    case 'unchecked':
      return { ...way, text: 'Not checked' };
    case 'missing':
      return { ...connect, text: 'Not installed' };
    case 'ok':
      return { ...way, active: true, text: info?.login.plan ?? 'Signed in' };
    case 'expired':
      return { ...connect, text: 'Sign-in expired' };
    case 'unknown':
      return { ...connect, text: 'Sign-in not confirmed' };
    default:
      return { ...connect, text: 'Not signed in' };
  }
}

function keyWay(backend: BackendId | undefined, info: AgentBackendInfo | undefined, own: boolean): Way {
  if (!backend) return { kind: 'api-key', active: false, text: 'Not offered' };
  const saved = !!info?.savedKey;
  const way = {
    kind: 'api-key',
    backend,
    info,
    active: false,
    ...(saved ? { removable: true } : {}),
  } as const;
  if (!info) return { ...way, text: 'Not checked' };
  if (!info.installed && own) return { ...way, text: 'Not installed', action: 'connect' };
  // A key from the shell the app was started in is not ours to remove.
  if (onKey(info)) return { ...way, active: true, text: saved ? 'In use' : 'From your environment' };
  if (saved) {
    const refused = info.login.status === 'signed-out' || info.login.status === 'expired';
    return { ...way, refused, text: refused ? 'Not accepted' : 'Saved' };
  }
  return info.installed ? { ...way, text: 'Not set', action: 'add-key' } : { ...way, text: 'Not set' };
}

/** The same two lines for every provider. */
export function connectionWays(
  provider: ProviderId,
  agents: ReadonlyMap<BackendId, AgentBackendInfo>,
): [account: Way, key: Way] {
  const { account, key } = backendsOf(provider);
  return [accountWay(account, agents.get(account)), keyWay(key, key && agents.get(key), key !== account)];
}

/** The one status on a provider's row: what its agents run on, else what is missing. */
export function connectionLabel([account, key]: readonly [Way, Way]): string {
  const active = [account.active && account.text, key.active && 'API key'].filter(Boolean);
  if (active.length) return active.join(' · ');
  return key.refused ? 'API key not accepted' : account.text;
}
