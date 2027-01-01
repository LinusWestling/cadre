/**
 * D20: the product name lives here and only here. Window titles, bundle ids,
 * data-dir names, env-var prefixes and UI copy all derive from APP_NAME.
 * Rename the product by changing these two lines.
 */
export const APP_NAME = 'Cadre';
/** Reverse-DNS prefix for bundle / app-user-model ids. Neutral, no personal values (D13). */
export const APP_ID_PREFIX = 'app.cadre';
/**
 * Earlier names (D41). Their data folder, per-repo folder and skill-link marker are still read so a renamed
 * install keeps its data. Only for migration: nothing new is ever written under these names.
 */
export const LEGACY_APP_NAMES: readonly string[] = ['aieditor'];

/** Lower-case name for folders, ids and the hub tool prefix: `Cadre` → `cadre`. */
export const APP_SLUG = APP_NAME.toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '');

/** Public tracker for the application, independent of the selected workspace. */
export const ISSUE_REPORT_URL = 'https://github.com/LinusWestling/cadre/issues/new';

export const APP_ID = `${APP_ID_PREFIX}.desktop`;
/**
 * The beta (D140) is its own installed app beside the official one: its version is `X.Y.Z-beta.N`, and its name,
 * id, data folder, icon and update feed follow from that version alone.
 */
export const isBeta = (version: string): boolean => /^\d+\.\d+\.\d+-beta\.\d+/.test(version);
/** The installed app's name, and so the name of its data folder. */
export const releaseName = (version: string): string => (isBeta(version) ? `${APP_NAME} Beta` : APP_NAME);
export const releaseId = (version: string): string => (isBeta(version) ? `${APP_ID}.beta` : APP_ID);

/** Prefix for environment variables the desktop shell passes to the daemon. */
export const APP_ENV_PREFIX = APP_NAME.toUpperCase().replace(/[^A-Z0-9]/g, '_');
/** Per-repo config folder, e.g. `.cadre/run.json` for dev-server run configs (D16). */
export const REPO_CONFIG_DIR = `.${APP_SLUG}`;
/** Per-repo folders of earlier names, read when the current one is missing. */
export const LEGACY_REPO_CONFIG_DIRS = LEGACY_APP_NAMES.map((n) => `.${n}`);
/** Name the hub MCP server is registered under. Unique so a user's own server can't shadow it (codex-acp #817). */
export const HUB_MCP_NAME = `${APP_SLUG}-hub`;

export const envVar = (name: string): string => `${APP_ENV_PREFIX}_${name}`;

/** Env var that carries a session's hub token to the shim (never argv: `ps` shows argv). */
export const HUB_TOKEN_ENV = envVar('HUB_TOKEN');
/** Env var carrying the per-session hook token into claude (and from there into the relay). */
export const HOOK_TOKEN_ENV = envVar('HOOK_TOKEN');
/**
 * App env vars an agent CLI is meant to receive: the hub token (the session's MCP server reads it
 * from the environment) and the per-session hook token. Every other `<APP_ENV_PREFIX>_*` var
 * configures the app itself (the packaged flag, the desktop token, the data dir) and must not
 * reach an agent or a user terminal: a CLI that inherits `CADRE_PACKAGED=1` refuses to run the
 * app's mock agents, and one that inherits the desktop token can talk to the daemon as the desktop.
 */
export const AGENT_APP_ENV_VARS: readonly string[] = [HUB_TOKEN_ENV, HOOK_TOKEN_ENV];

export const STARTER_TOUR =
  'Read this project and give me a short tour. Explain what it does, how it is organized, and where I should start reading. Do not edit files or run commands.';
