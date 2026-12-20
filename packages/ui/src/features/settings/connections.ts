import { type AgentBackendInfo, type BackendId, PROVIDERS, type ProviderId } from '@aieditor/shared';
import { connectState, statusText } from '../../domains/agents/connectLogic.ts';

export function connectionLabel(info: AgentBackendInfo | undefined) {
  const text = statusText(info);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Keep every unfinished backend visible, even when its sibling is already signed in. */
export function providerConnection(
  provider: ProviderId,
  agents: ReadonlyMap<BackendId, AgentBackendInfo>,
  waiting?: BackendId,
) {
  const ids = PROVIDERS[provider].backends;
  const known = ids.flatMap((id) => agents.get(id) ?? []);
  const signedIn = known.filter((info) => connectState(info) === 'ok').length;
  const setup = known.filter((info) => info.backend === waiting || connectState(info) !== 'ok');
  const label =
    ids.length === 1 || !known.length
      ? connectionLabel(known[0])
      : signedIn === ids.length
        ? `${signedIn} backends signed in`
        : `${signedIn} of ${ids.length} backends signed in`;
  return { label, setup };
}
