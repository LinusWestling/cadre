import { AGENT_APP_ENV_VARS, APP_ENV_PREFIX } from '@aieditor/shared';

/**
 * Base environment for agent CLIs (session children and probes): every defined variable of `base`
 * except a parent Claude session's `CLAUDE*` vars (CLAUDECODE included), which must never reach a CLI,
 * and the app's own `<APP_ENV_PREFIX>_*` vars, except the ones agents are meant to receive.
 *
 * The app's vars change the app's behaviour, not the agent's: a CLI that inherits
 * `CADRE_PACKAGED=1` refuses to run the repo's mock agents, and one that inherits the desktop token
 * can talk to the daemon as the desktop. Only the hub and hook tokens (AGENT_APP_ENV_VARS) pass on.
 * Terminal PTYs use their own policy (terminal ptyEnv), which drops every app var.
 */
export function agentEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    if (k.startsWith('CLAUDE')) continue;
    if (k.startsWith(`${APP_ENV_PREFIX}_`) && !AGENT_APP_ENV_VARS.includes(k)) continue;
    out[k] = v;
  }
  return out;
}
