# Cadre

Run Claude Code, Codex, Gemini and other coding agents side by side in your own Git repositories. Cadre is a desktop app for macOS, Windows and Linux. Each session uses an installed CLI and its existing login. Choose a shared checkout or a separate Git worktree, inspect the diff and run the branch in Preview.

[Download Cadre](https://cadre.norrbits.com/#download) · [Setup guide](https://cadre.norrbits.com/docs/) · [Build from source](#run-from-source) · [Develop](#develop) · [Architecture](docs/ARCHITECTURE.md) · [License](#license)

[![Cadre desktop showing an agent session and a release review](https://cadre.norrbits.com/workspace.png)](https://cadre.norrbits.com/)

## Working with agents

- [Use Claude Code and Codex together](https://cadre.norrbits.com/guides/claude-code-and-codex/) to implement a change and independently review the staged patch.
- [Run parallel Git worktrees](https://cadre.norrbits.com/features/git-worktrees/) when two agents need to edit files at once.
- [Share MCP servers](https://cadre.norrbits.com/integrations/shared-mcp/) across new chats or [manage connections from a terminal](#manage-mcp-connectors-from-a-terminal).
- [Pair your iPhone](https://cadre.norrbits.com/features/mobile/) (app in beta testing) to answer questions while the agents run on your computer.

<details>
<summary>Watch an agent delegate a release review (8 seconds)</summary>

![The Agent map shows delegated checks finishing in a sample release review](docs/agent-map.gif)

Recorded with the [mock agent](packages/mock-agent/README.md).

</details>

## Develop

Use Node 24+ and Git. Start with the [contributor guide and file map](AGENTS.md) and the
[architecture and ownership rules](docs/ARCHITECTURE.md). The [decision log](docs/DECISIONS.md) records why those
choices were made. The nearest area README maps the files you will change.

```bash
npm ci
npm run build -w @aieditor/shared
npm run lint && npm run typecheck && npm test && npm run check:boundaries
```

The required CI check runs on Ubuntu. Separate jobs cover macOS processes and file paths, Windows
terminals and Windows CLI launchers. A merge to `beta` or `main` reuses a successful PR test run only for an
identical Git tree. New tests get an isolated worker by default. Only the stateless UI tests listed
in `vitest.config.ts` share workers. Run `npm test -- --project ui-logic --sequence.shuffle.files` to
check those tests in a different order.

For QA, use `npm run qa:serve` or `npm run qa:desktop`. Both use a seeded repository and
[mock agents](packages/mock-agent/README.md). Tests and debugging use mocked or recorded responses.
`npm run dev` starts the daemon and Vite. `npm run app` builds and opens the packaged desktop app.
Those commands can use installed agent accounts.

The Electron shell starts the daemon. The daemon owns sessions, repositories and processes. The React app here is
the desktop window; the iPhone app lives in its own repository. All of them use the
[shared contracts](packages/shared/src/README.md). The product name lives in
`packages/shared/src/app.ts`.

Working on Cadre in Cadre: open this folder (the one with `package.json`) as the repository, not its parent, so agents see the git history.

Contributing: open pull requests against `beta`. They need a green CI, and only the owner merges. `main` holds the official release and accepts pull requests only from `beta`, or from `hotfix/...` for an urgent fix.

The [Security workflow](.github/workflows/security.yml) runs on pull requests, pushes to `beta` and `main` and every Monday. CodeQL scans JavaScript, TypeScript and GitHub Actions workflows. The npm audit job reports known vulnerabilities and fails on high or critical findings in production dependencies or critical findings in development dependencies. To reproduce it locally, run the two `npm audit` commands in the workflow.

Versions and releases: the version is the latest `vX.Y.Z` git tag (between tags a checkout shows e.g. `0.1.1-3-gabc1234`); the `version` fields in package.json are unused placeholders. Every merge to `beta` tags the next `vX.Y.Z-beta.N` and releases **Cadre Beta**, an app of its own with its own data and updates. Merging `beta` into `main` releases that `vX.Y.Z` as the official app; a hotfix releases the next patch. GitHub Actions builds the installers (`.github/workflows/version.yml`, `release.yml`). Put `Version: X.Y.Z` in a PR description to release a different version.

A release's Windows installer comes with its SHA-256 (`Cadre-Setup-x.y.z.exe.sha256`) and the install script (`scripts/install.ps1`), both added by `release.yml`.

Packaging by hand: `npm run package:win` (NSIS installer), `package:mac`, `package:linux`, `package:win:store` (Microsoft Store), `package:dir` (unpacked app, what `npm run app` uses).

## Install a release

[Windows](#install-on-windows) · [macOS](#install-on-macos) · [Linux](#install-on-linux) · [Agent CLI setup](#before-you-start) · [First run](#first-run) · [Updating](#updating)

The downloads are **Cadre Beta** for now: it is updated often, and things can break. It is an app of its own, with its own sessions and settings, beside the official Cadre. Take the newest version marked **Pre-release** on the [Releases](../../releases) page.

## Install on Windows

Open **PowerShell** (Start menu, type "PowerShell") and paste this one line:

```powershell
irm https://github.com/LinusWestling/cadre/releases/download/beta-feed/install.ps1 | iex
```

That installs **Cadre Beta**, the version to use right now. The official version installs beside it:

```powershell
irm https://github.com/LinusWestling/cadre/releases/latest/download/install.ps1 | iex
```

It finds the latest release, downloads `Cadre-Setup-x.y.z.exe`, checks it against the SHA-256 checksum published with the release, and opens the setup wizard. Pick the folder (the default is fine) and finish. Cadre appears in the Start menu and on the desktop.

It installs for your user only, so there is no administrator prompt. Your sessions and settings live in `%APPDATA%\Cadre`.

**Why a command and not a download button?** The installer is not signed yet. A browser marks every file it downloads as "from the internet", and Windows then stops an unsigned installer with "Windows protected your PC" or "this file is not trusted". A file fetched by PowerShell has no such mark, so the same installer starts normally. The script is short and you can [read it first](scripts/install.ps1): it changes no Windows setting, never asks for administrator rights, and only runs the installer after the checksum matches.

**Already downloaded the installer in a browser?** Any of these works:

- Run it. When SmartScreen says "Windows protected your PC", click **More info**, then **Run anyway**.
- No **Run anyway** button: right-click the file → **Properties** → tick **Unblock** at the bottom → **OK**, then run it.
- Or in PowerShell: `Unblock-File "$HOME\Downloads\Cadre-Setup-x.y.z.exe"`, then run it.

**Work computers.** If your administrator only allows signed or approved apps (AppLocker, Windows Defender Application Control), or Smart App Control is on, Windows refuses the installer however it was downloaded. Nothing above changes that, and it is not meant to: these steps do not get around company rules. Some organisations also block downloads or scripts in PowerShell, and then the one-line install stops with an error. Ask your IT department to allow Cadre, or wait for the Microsoft Store version, which Microsoft signs. It is planned but not available yet.

**Uninstall:** Settings → Apps → Installed apps → Cadre → Uninstall. Your settings and sessions in `%APPDATA%\Cadre` are kept; delete that folder too for a clean slate.

## Install on macOS

Download **`Cadre-Beta-x.y.z-beta.n-mac-arm64.dmg`** from [Releases](../../releases) (Apple silicon) and drag Cadre Beta to Applications. It is signed with a Developer ID and notarized by Apple.

## Install on Linux

Download **`Cadre-Beta-x.y.z-beta.n-x86_64.AppImage`** from [Releases](../../releases), then `chmod +x` it and run it.

## Run from source

If you would rather build Cadre yourself than run a downloaded file, you can build the same desktop app from a clone. This works on macOS, Windows and Linux and builds for your own OS and CPU (an Intel Mac works too).

**You need** [Git](https://git-scm.com) and [Node.js](https://nodejs.org) **24 or newer** (`node -v` to check), plus the agent CLIs from [Before you start](#before-you-start).

```bash
git clone https://github.com/LinusWestling/cadre.git
cd cadre
npm ci
npm run app
```

`npm run app` builds the packaged app into `apps/desktop/release/` and opens it. The first build takes a few minutes. After that it opens straight away, and it rebuilds only when the checkout has changed. To force a rebuild, use `npm run app -- --rebuild`.

**Updating a source build.** A build from source does **not** update itself: the update popup says "This build does not update itself". To get the latest version, quit Cadre and run:

```bash
git pull
npm ci          # only needed when package-lock.json changed, but always safe
npm run app
```

Notes:

- A source build shares its data folder with the installed app of the same name, so your sessions and settings carry over. Run only one of them at a time. A build from the `beta` branch is Cadre Beta.
- On macOS a local build is not quarantined, so it opens without the right-click step. You can also drag `apps/desktop/release/mac-arm64/Cadre.app` (`mac/` on Intel) to Applications, but it will still not update itself.
- To get automatic updates later, install a release instead (see above).

## Before you start

You need two things on the computer, then Cadre does the rest.

**1. Git**: [git-scm.com](https://git-scm.com/downloads) (macOS: `xcode-select --install`; Linux: your package manager). Check with `git --version`.

**2. At least one agent CLI, installed and signed in.** Choose an agent in **Settings → Agents & models** or use the commands below. Open a new terminal after installing a CLI.

For an npm-based installation, install [Node.js LTS](https://nodejs.org) first.

| Agent | Install | Sign in |
|---|---|---|
| Claude Code | `npm install -g @anthropic-ai/claude-code` | `claude auth login` |
| Codex | `npm install -g @openai/codex @agentclientprotocol/codex-acp` | `codex login` |
| Gemini CLI | `npm install -g @google/gemini-cli` | run `gemini`, choose *Login with Google* (or set `GEMINI_API_KEY`) |
| Kimi Code | `npm install -g @moonshot-ai/kimi-code` | `kimi acp --login` |
| MiniMax Code | `npm install -g @minimax-ai/code@latest --registry=https://registry.npmjs.org/ --ignore-scripts=false --include=optional --allow-scripts=@minimax-ai/code,better-sqlite3` | `mcode login --region global` (use `--region cn` for mainland China) |
| Grok Build | [Grok installer](https://github.com/xai-org/grok-build#readme) | `grok login` |
| Muse Code | [Meta installer](https://dev.meta.ai/docs/muse-code) | `muse login` |
| GitHub Copilot | `npm install -g @github/copilot` | `copilot login` |
| Mistral Vibe | [Vibe installer](https://docs.mistral.ai/vibe/code/cli) | `vibe --setup` |

If Cadre shows “sign-in not confirmed”, the CLI may have no account status check. Use **Sign in** if you haven't already signed in, then start a chat. On Windows, install [uv](https://docs.astral.sh/uv/getting-started/installation/) before installing Vibe through Cadre.

You only need the ones you want to use. Each CLI keeps its own sign-in; Cadre does not. The **Sign in** buttons inside Cadre run the same commands for you in its terminal drawer.

## First run

1. Cadre opens a short setup: **choose a project** (a Git repository, or any folder, for example one that holds several repositories).
2. Cadre recommends an agent using the account you choose and the CLIs it finds. Install or sign in from setup if needed.
3. Choose **Continue to first task**. Try **Explain this project** for a guided tour, or write your own prompt. Check the selected checkout before sending.
4. Pair your phone later in Settings if you want to follow work remotely.

## Manage MCP connectors from a terminal

From a [source checkout](#run-from-source) with Node 24+ and `npm ci` complete, run these commands as the same user who runs Cadre. The CLI uses the desktop data folder by default. Open Cadre once to create it. For a development daemon, set `CADRE_DATA_DIR` to its existing data folder (normally `.dev-data` in the checkout).

Pipe one JSON object to `add` or `replace NAME`. These examples use a placeholder server address and a local executable you would replace with your own trusted server.

```bash
echo '{"name":"docs","enabled":true,"transport":"http","url":"https://tools.example.com/mcp"}' | npm run --silent connectors -- add
echo '{"name":"local","enabled":false,"transport":"stdio","command":"my-mcp-server","args":["--stdio"]}' | npm run --silent connectors -- add
npm run --silent connectors -- list
npm run --silent connectors -- enable local
npm run --silent connectors -- disable docs
npm run --silent connectors -- remove docs
```

For `http` or `sse`, supply request headers in `headers`. For `stdio`, supply environment variables in `env`. Both are JSON objects with string values. Pipe sensitive JSON from a secret manager or a private file outside the repository. Keep secrets out of shell history, URLs and command arguments. Cadre stores credentials in `connectors.json` (mode 0600 on Unix). The list shows only names, transports, enabled states and key names.

`add` refuses duplicates. **Replacement takes the complete connector.** Omitted keys are removed. To keep a stored value, include its key with a JSON `null` value, for example `"headers":{"Authorization":null}`. Cadre only reuses headers at the same URL. Use `enable` or `disable` to change just the enabled state.

```bash
echo '{"name":"local","enabled":true,"transport":"stdio","command":"my-mcp-server","args":["--stdio","--quiet"]}' | npm run --silent connectors -- replace local
```

In a build that includes this CLI, **Settings → Integrations** refreshes automatically and new sessions pick up saved changes immediately. Existing agent processes keep their launch configuration. Quit older builds before editing because they cache connectors and do not share the write lock. If a crash leaves the folder `connectors.json.lock` behind, close Cadre and all connector commands before removing that empty folder.

See the [Integrations guide](packages/daemon/src/modules/connectors/README.md) for setup and import.

## Track work across chats

**Tasks** under each project in the sidebar is your own list for work that runs over many chats. Click it to add a task, give it a checklist, tick items off and finish it. Agents cannot read or change your tasks, and archiving or deleting chats leaves them alone.

When a request is clearly bigger than one session, the agent may suggest a task once in that chat. Edit the suggestion and choose **Add to Tasks**, or **Not now**. You can also ask for one: "make a task of this".

**Remove** in a task's **⋯** menu moves it to **Archive**, where you can restore it or delete it for good.

Under **Settings → Skills & guidance → Cadre prompts**, customize the first-message task suggestion and model check. A model suggestion leaves the session unchanged. Ask an agent to propose a prompt change in chat and review the exact revision on desktop. It needs your approval even in Yolo.

## Review a result

When a desktop agent finishes in a Git checkout, the result shows the checkout and comparison branch. Counts include other work in that checkout. **Review changes** opens the diff. You can also ask a fresh agent session to review it.

**Run checks** shows the available npm scripts (`typecheck`, `lint`, `test`, `check:boundaries`). Only run them in a project you trust. Automatic runs are optional and scoped to the checkout until restart or a change to the package manifest or npm configuration. **Verified** means those local checks passed for the observed checkout. Confirm any remaining requirements yourself.

For GitHub pull requests, install and sign in to the GitHub CLI. Commit changes before publishing and check the destination in the confirmation dialog. CI results are separate from local checks.

If a message has unconfirmed delivery, check the transcript before sending it again. Cadre can recover queued attachments from disk and warns you if a saved file is missing.

## Updating

**Installed release:** Cadre checks GitHub Releases on launch and every few hours. When an update is ready, an **Update** button appears in the top bar: click it to install and restart. Sessions are saved and resume where the CLI supports it. **Profile menu → Check for updates** checks right away.

**Source build:** see [Updating a source build](#run-from-source).

## License

Cadre is licensed under the [Functional Source License 1.1, Apache 2.0 future license](LICENSE.md) (`FSL-1.1-ALv2`).

- **You may** use it, clone it, build it, change it and share your changes, for yourself or at work. That covers your company's internal use, education, research and consulting for clients who use it.
- **You may not** offer it, or something built from it, as a commercial product or service that competes with Cadre.
- **Two years after each version is released**, that version is also available under the Apache License 2.0, with no restrictions on competing use.

The name "Cadre" and its logo are not covered by the license.
