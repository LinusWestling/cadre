import type { BackendId } from './agents.ts';

/**
 * Everything the app needs to know about one agent CLI (a "harness"), in one place: how to launch it,
 * install it, sign in and confirm the sign-in. The daemon launches and probes from this, the UI offers
 * Install / Sign in from it. `Record<BackendId, …>`: a new backend does not compile until it has an entry,
 * so install and sign-in work for it the same way as for the others.
 */
export interface HarnessSpec {
  /** Short name for lists ("Codex CLI"). */
  name: string;
  /** The CLI on PATH and its fixed args for the agent server (ACP) or the native PTY. */
  launch: { command: string; args: string[] };
  /**
   * How to install it. `argv` runs in the terminal drawer (no shell unless the argv is `sh -c …` itself);
   * `url` is a download page for CLIs without a command-line install.
   */
  install: { argv: string[]; url?: string } | { argv?: undefined; url: string };
  /** Windows alternative when the default installer requires a POSIX shell. */
  windowsInstall?: string[];
  /** Folders under $HOME the installer puts the binary in when they may not be on PATH (`.local/bin`). */
  binDirs?: string[];
  /**
   * Sign-in when the agent does not advertise a terminal auth method: a full argv, or args appended to
   * the resolved launch command (`agy acp --login`). `drop` is the server arguments the sign-in does without
   * (`mcode login`, not `mcode acp login`). Absent: no CLI sign-in (API key only).
   */
  login?: HarnessCommand;
  /** How the CLI takes an API key. Absent: it has none of its own (GitHub Copilot, Antigravity, native Claude). */
  apiKey?: HarnessApiKey;
  /**
   * Sign-in check for an agent whose ACP has no `auth/status`: run `[command, ...args]` (command = the
   * resolved launch binary); signed in when stdout matches.
   */
  loginCheck?: { args: string[]; signedIn: RegExp };
  /**
   * For an agent that sends no ACP `usage_update`: a local slash command (no model call) the app runs
   * quietly after each turn, and how to read context use from its reply (`used` / `size` groups, digits
   * with optional commas). Its prompt and reply never show in the chat.
   */
  usageCommand?: { prompt: string; context: RegExp };
}

/** One line without spaces: a paste of something else is stopped before it reaches a CLI. */
export const API_KEY_RE = /^[\x21-\x7e]{8,512}$/;

/** A full argv, or args after the resolved launch command without its server arguments (`drop`). */
export type HarnessCommand = { argv: string[] } | { launchArgs: string[]; drop?: string[] };

export interface HarnessApiKey {
  /** Where the user creates a key. */
  url: string;
  /** The variable the CLI reads the key from. Without `cli` the daemon keeps the key and sets this at every launch. */
  env: string;
  /** What else the CLI needs in its environment before it uses the key. */
  with?: Record<string, string>;
  /** The CLI's account sign-in wins over the key, so this runs before the key is kept. */
  signOut?: HarnessCommand;
  /** Saving a key ends the account sign-in: the CLI holds one or the other. */
  endsSignIn?: boolean;
  /** What happens to the CLI account or key when the user removes it. */
  keyRemoval?: 'sign-out' | 'stop-using';
  /** The CLI keeps the key itself: `save` gets it in `env`, or on stdin. */
  cli?: { save: HarnessCommand; stdin?: boolean; remove: HarnessCommand };
  /** For a CLI whose ACP does not say which one it uses: run like `loginCheck`, a match means the key. */
  check?: { command: HarnessCommand; active: RegExp };
}

const npm = (...pkgs: string[]) => ['npm', 'install', '-g', ...pkgs];

export const HARNESSES: Record<BackendId, HarnessSpec> = {
  'claude-native': {
    name: 'Native · subscription',
    launch: { command: 'claude', args: [] },
    install: { argv: npm('@anthropic-ai/claude-code') },
    login: { argv: ['claude', 'auth', 'login'] },
  },
  'claude-acp': {
    name: 'ACP · API key',
    // Hide the claude.ai subscription login: subscription users go native (D22).
    launch: { command: 'claude-agent-acp', args: ['--hide-claude-auth'] },
    install: { argv: npm('@agentclientprotocol/claude-agent-acp') },
    // API key only: ANTHROPIC_API_KEY (D22).
    apiKey: { url: 'https://platform.claude.com/settings/keys', env: 'ANTHROPIC_API_KEY' },
  },
  'codex-acp': {
    name: 'Codex CLI',
    launch: { command: 'codex-acp', args: [] },
    install: { argv: npm('@openai/codex', '@agentclientprotocol/codex-acp') },
    login: { argv: ['codex', 'login'] },
    apiKey: {
      url: 'https://platform.openai.com/api-keys',
      env: 'OPENAI_API_KEY',
      endsSignIn: true,
      keyRemoval: 'sign-out',
      cli: {
        save: { argv: ['codex', 'login', '--with-api-key'] },
        stdin: true,
        remove: { argv: ['codex', 'logout'] },
      },
    },
  },
  'antigravity-acp': {
    name: 'Antigravity · Google account',
    launch: { command: 'agy', args: ['acp'] },
    // Google's official installer (antigravity.google/docs/cli/install); it puts `agy` in ~/.local/bin.
    install: {
      argv: ['sh', '-c', 'curl -fsSL https://antigravity.google/cli/install.sh | bash'],
      url: 'https://antigravity.google/docs/cli/install',
    },
    binDirs: ['.local/bin'],
    login: { launchArgs: ['--login'] },
  },
  'gemini-cli-acp': {
    name: 'Gemini CLI · API key',
    launch: { command: 'gemini', args: ['--acp'] },
    install: { argv: npm('@google/gemini-cli') },
    login: { argv: ['gemini'] },
    apiKey: { url: 'https://aistudio.google.com/apikey', env: 'GEMINI_API_KEY' },
  },
  'kimi-acp': {
    name: 'Kimi CLI',
    launch: { command: 'kimi', args: ['acp'] },
    install: { argv: npm('@moonshot-ai/kimi-code') },
    login: { launchArgs: ['--login'] },
    // Kimi Code 2.x has no ACP auth/status; `kimi provider list` shows `… source=oauth` once signed in.
    loginCheck: { args: ['provider', 'list'], signedIn: /\bsource=\w+/ },
    // KIMI_API_KEY is not read from the environment. This is: it adds one model and leaves config.toml alone.
    apiKey: {
      url: 'https://platform.kimi.ai/console/api-keys',
      env: 'KIMI_MODEL_API_KEY',
      with: { KIMI_MODEL_NAME: 'kimi-k3.1-pro', KIMI_MODEL_MAX_CONTEXT_SIZE: '1048576' },
    },
    // No usage_update over ACP; `/usage` answers locally: "Context: 1234 / 1048576 tokens (0%)".
    usageCommand: { prompt: '/usage', context: /Context:\s*(?<used>[\d,]+)\s*\/\s*(?<size>[\d,]+)/ },
  },
  'minimax-acp': {
    name: 'MiniMax Code CLI',
    launch: { command: 'mcode', args: ['acp'] },
    install: {
      argv: npm(
        '@minimax-ai/code@latest',
        '--registry=https://registry.npmjs.org/',
        '--ignore-scripts=false',
        '--include=optional',
        '--allow-scripts=@minimax-ai/code,better-sqlite3',
      ),
    },
    binDirs: ['.minimax-code/bin'],
    login: { launchArgs: ['login', '--region', 'global'], drop: ['acp'] },
    apiKey: {
      url: 'https://platform.minimax.io/console/keys',
      env: 'MCODE_PROVIDER_API_KEY',
      keyRemoval: 'stop-using',
      cli: {
        save: { launchArgs: ['provider', 'set-minimax-key'], drop: ['acp'] },
        // It has no command that forgets the key, only one that stops using it.
        remove: { launchArgs: ['provider', 'use', 'token-plan'], drop: ['acp'] },
      },
      check: {
        command: { launchArgs: ['provider', 'list'], drop: ['acp'] },
        active: /^\s*\*\s*minimax_api\b/m,
      },
    },
  },
  'grok-acp': {
    name: 'Grok Build',
    launch: { command: 'grok', args: ['agent', 'stdio'] },
    windowsInstall: ['powershell.exe', '-NoProfile', '-Command', 'irm https://x.ai/cli/install.ps1 | iex'],
    install: {
      argv: ['sh', '-c', 'curl -fsSL https://x.ai/cli/install.sh | bash'],
      url: 'https://github.com/xai-org/grok-build',
    },
    binDirs: ['.local/bin', '.grok/bin'],
    login: { launchArgs: ['login'], drop: ['agent', 'stdio'] },
    apiKey: {
      url: 'https://console.x.ai',
      env: 'XAI_API_KEY',
      endsSignIn: true,
      signOut: { launchArgs: ['logout'], drop: ['agent', 'stdio'] },
    },
  },
  'muse-acp': {
    name: 'Muse Code',
    launch: { command: 'muse', args: ['acp'] },
    windowsInstall: ['powershell.exe', '-NoProfile', '-Command', 'irm https://dev.meta.ai/install.ps1 | iex'],
    install: {
      argv: ['sh', '-c', 'curl -fsSL https://dev.meta.ai/install.sh | bash'],
      url: 'https://dev.meta.ai/docs/muse-code',
    },
    binDirs: ['.local/bin'],
    login: { launchArgs: ['login'], drop: ['acp'] },
    apiKey: { url: 'https://dev.meta.ai/docs/muse-code/auth', env: 'META_API_KEY' },
  },
  'copilot-acp': {
    name: 'GitHub Copilot CLI',
    launch: { command: 'copilot', args: ['--acp', '--stdio'] },
    install: { argv: npm('@github/copilot') },
    binDirs: ['.local/bin'],
    login: { launchArgs: ['login'], drop: ['--acp', '--stdio'] },
  },
  'mistral-acp': {
    name: 'Mistral Vibe',
    launch: { command: 'vibe-acp', args: [] },
    windowsInstall: ['uv', 'tool', 'install', '--python', '3.14', 'mistral-vibe'],
    install: {
      argv: ['sh', '-c', 'curl -LsSf https://mistral.ai/vibe/install.sh | bash'],
      url: 'https://docs.mistral.ai/vibe/code/cli',
    },
    binDirs: ['.local/bin'],
    login: { argv: ['vibe', '--setup'] },
    apiKey: {
      url: 'https://console.mistral.ai/api-keys',
      env: 'MISTRAL_API_KEY',
      // Without this an account sign-in wins over the key.
      with: { VIBE_AUTH_MECHANISM: 'api_key' },
    },
  },
};

export function installArgv(id: BackendId, windows = false) {
  const h = HARNESSES[id];
  return windows && h.windowsInstall ? h.windowsInstall : h.install.argv;
}

/** The install as one line for display and copying. */
export function installLine(id: BackendId, windows = false): string {
  const argv = installArgv(id, windows);
  if (!argv) return HARNESSES[id].install.url ?? '';
  if (argv[0] === 'sh' && argv[1] === '-c') return argv[2] ?? '';
  if (argv[0] === 'powershell.exe') return argv.at(-1) ?? '';
  return argv.join(' ');
}

/** The sign-in argv for a resolved launch, when the agent did not advertise its own. */
export function harnessLogin(
  id: BackendId,
  launch?: { command: string; args: string[] },
): string[] | undefined {
  const { login } = HARNESSES[id];
  return login && harnessArgv(id, login, launch);
}

/** One of a harness's own commands as an argv for its resolved launch. */
export function harnessArgv(
  id: BackendId,
  l: HarnessCommand,
  launch?: { command: string; args: string[] },
): string[] {
  const { launch: defaultLaunch } = HARNESSES[id];
  if ('argv' in l) return [...l.argv];
  const base = launch ?? defaultLaunch;
  const args = [...base.args];
  const drop = l.drop ?? [];
  if (drop[0]?.startsWith('-')) {
    // A Windows npm shim can put a script path before the ACP flags.
    for (const flag of drop) {
      const index = args.indexOf(flag);
      if (index >= 0) args.splice(index, 1);
    }
  } else if (drop.length) {
    const matches = (start: number) => drop.every((word, i) => args[start + i] === word);
    const isProvider = (word: string) =>
      word
        .split(/[/\\]/)
        .at(-1)
        ?.replace(/\.(exe|cmd|bat)$/i, '')
        .toLowerCase() === defaultLaunch.command;
    // Match the whole subcommand after the provider executable when a wrapper carries it.
    const wrapped = isProvider(base.command)
      ? -1
      : args.findIndex((arg, i) => isProvider(arg) && matches(i + 1));
    const start = wrapped + 1;
    if (matches(start)) args.splice(start, drop.length);
  }
  return [base.command, ...args, ...l.launchArgs];
}
