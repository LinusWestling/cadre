# Mac App Store feasibility for Cadre

Research only. No code was changed. Written 2026-12-18 against Electron 45, electron-builder 26 and Apple's
current App Review Guidelines.

## Short answer

The `mas` target of electron-builder works with this stack, but the app cannot pass App Review as it is.
App Sandbox is mandatory on the Mac App Store, and the sandbox removes the ability to run programs the app
did not ship. Cadre's whole product is running the user's own programs: agent CLIs, git, shells, dev servers,
tunnels. A Store build would be a different, much smaller app.

This matches decision D19 in `docs/DECISIONS.md`, which already ruled the Store out for the same reason.

Recommendation: stay with Developer ID + notarization (option c below). Details in section 3.

## 1. Does electron-builder's `mas` target work for this app?

Yes, technically. The build would work; the app inside it would not.

What the target needs:

- **Electron MAS build.** Apps signed for the Store only run under App Sandbox, and the normal darwin build of
  Electron fails to launch there. Electron still publishes MAS builds: release v45.8.2 has
  `electron-v45.8.2-mas-arm64.zip` and `-mas-x64.zip`. electron-builder picks the `mas` variant for the
  `mas` target on its own.
- **Certificates.** A Mac App Distribution certificate (called "Apple Distribution" in Xcode; older name
  "3rd Party Mac Developer Application") signs the app. A Mac Installer Distribution certificate signs the
  `.pkg` uploaded to App Store Connect.
- **Provisioning profile.** MAS apps need one, tied to the App ID and the certificate, and it must list every
  entitlement the app uses. Apps downloaded from the Store do not carry the profile; App Store Connect checks
  it at submission.
- **Entitlements.** Two plists: `entitlements.mas.plist` for the app and `entitlements.mas.inherit.plist`
  for every nested executable (Electron helpers, frameworks, `.node` files). Minimum for Electron:
  `com.apple.security.app-sandbox`, `com.apple.security.cs.allow-jit`. Cadre would also need
  `com.apple.security.network.client` and `com.apple.security.network.server` (the daemon listens on
  127.0.0.1) and `com.apple.security.files.user-selected.read-write` (repo picker).
- **Helper apps.** Electron's GPU, Renderer and Plugin helpers are signed with the inherit entitlements. The
  daemon is a `utilityProcess` inside Electron, not a separate bundle, so it inherits the sandbox too.
- **Native modules.** `node-pty` ships N-API prebuilds and is already unpacked from the asar
  (`asarUnpack: ['**/*.node']`). In a MAS build every nested binary, including `spawn-helper` and the
  `.node` files, must be signed with the inherit entitlements. electron-builder does this. Hardened Runtime
  must be off for the MAS target.
- **No notarization.** Apple signs and notarizes Store builds itself.

Config sketch for electron-builder 26 (flat keys; v27 moves them under `mas.sign`):

```js
mas: {
  type: 'distribution',
  category: 'public.app-category.developer-tools',
  hardenedRuntime: false,
  entitlements: 'build/entitlements.mas.plist',
  entitlementsInherit: 'build/entitlements.mas.inherit.plist',
  provisioningProfile: 'build/Cadre_AppStore.provisionprofile',
},
masDev: { /* same, with a Development profile */ },
```

## 2. The hard blockers

App Sandbox is not optional: "To distribute a macOS app through the Mac App Store, you must enable the App
Sandbox capability" (Apple). Guideline 2.4.5(i) says the same. Everything below follows from that.

**Child processes inherit the sandbox.** Apple's own engineers state it plainly: things that are not apps
always inherit the sandbox from the parent process. A bundled helper marked `com.apple.security.inherit` only
declares that inheritance; it does not escape anything. So a sandboxed Cadre cannot run `claude`, `codex`,
`git`, `zsh`, `npm` or a dev server from the user's PATH and get them outside the sandbox.

**Reading and executing files outside the bundle is denied.** Homebrew (`/opt/homebrew`), npm globals
(`~/.local`, `/usr/local`), nvm, `~/.claude`, `~/.codex`, `~/.ssh`, `~/.gitconfig` are all outside
the container. `core/shellPath.ts` already runs `$SHELL -ilc env` to learn the user's PATH; that call
cannot work in the sandbox.

| Feature | What breaks in a MAS build | Workaround | Verdict |
|---|---|---|---|
| Agent CLIs (`agents/launch.ts` `resolveLaunch`) | CLIs on PATH are outside the bundle; sandbox denies exec and reading their config and credentials | None that App Review accepts | Blocked |
| Terminal drawer and Claude native mode (`terminal/pty.ts`, node-pty) | Spawns `$SHELL -l`; reads rc files in the home directory | A bundled shell could run, but it stays sandboxed and cannot see the user's setup | Blocked in practice |
| Git module | `/usr/bin/git` and the Command Line Tools live outside the container | Bundle a git binary and give it scoped folder access | Large effort, partial |
| Repos, worktrees, `fs` module | Arbitrary paths; `../<repo>.wt/<branch>` siblings are outside any folder the user picked | `files.user-selected.read-write` plus security-scoped bookmarks per repo | Possible, but every path needs a picker and a bookmark |
| Dev servers, connectors (stdio MCP servers) | Arbitrary commands | None | Blocked |
| Remote access (tailscale, cloudflared) | Spawns CLIs, opens Tailscale.app, downloads `cloudflared` | None; downloading code is 2.4.5(iv) | Blocked |
| Daemon HTTP/WS on 127.0.0.1 | Needs `network.server` | Entitlement exists | Allowed, but App Review has rejected `network.server` when the feature was not demonstrable |
| `electron-updater`, Squirrel staging (`updater.ts`, `install.ts`) | The MAS build of Electron disables `autoUpdater` and `crashReporter`; 2.4.5(vii) forbids other update mechanisms | App Store updates only | Blocked by design |
| Private APIs | Store review rejects private API use; the MAS Electron build exists to avoid that | Use the MAS build | Fine |
| Open at login (`loginItem.ts`, D78) | 2.4.5(iii) allows it only with consent; Store login items go through ServiceManagement | Rework | Risk |
| Legacy data migration (`legacyData.ts`) | Reads the old Application Support folder outside the container | Rework | Small |

**Workarounds, and whether Apple accepts them:**

- **Temporary-exception entitlements** (`com.apple.security.temporary-exception.*`): documented, but App
  Review rejects them in practice. Apple forum threads show rejections for
  `temporary-exception.sbpl` (iokit-open), for `temporary-exception.apple-events` against Finder and
  Terminal (rejected during TestFlight review), and a DTS engineer writing that App Review "rarely approves
  folks to use temporary exception entitlements". There is no temporary exception that allows executing
  arbitrary user binaries.
- **User-selected folders and security-scoped bookmarks**: legitimate and accepted. The user picks a repo
  folder once, the app stores a security-scoped bookmark and calls
  `startAccessingSecurityScopedResource()` on later launches. This covers reading and writing a repo. It does
  not cover running programs inside it, and worktrees in a sibling directory would need their parent folder
  selected.
- **XPC helper**: does not help. A helper bundled in the app runs in the app's sandbox. Getting an
  unsandboxed helper means installing code outside the bundle, which 2.4.5(ii) and 2.4.5(iv) forbid.
- **Apple Events to Terminal**: rejected (see above).

**Other rules that bite:**

- 2.4.5(ii): self-contained single app bundle, no code or resources installed in shared locations.
- 2.4.5(iv): may not download or install additional code or resources that add functionality.
- 2.5.2: may not read or write data outside the designated container, nor execute code that changes the
  app's features.
- 4.2.3(i): "Your app should work on its own without requiring installation of another app to function."
  Cadre needs the user to install agent CLIs.

**How comparable tools ship.** A 2026 study of Homebrew's top 200 macOS apps found 9 of 110 developer and
infrastructure apps (8.2%) on the Store. Outside the Store: Visual Studio Code, Cursor, Zed, Ghostty, iTerm2,
Docker Desktop, OrbStack. Panic's Nova is not on the Store because its extensions execute arbitrary code and
it cannot be fully sandboxed (secondary source). Xcode is on the Store, but it is Apple's own app and does
not face third-party review the same way. On the Store with reduced features: Tailscale (its docs recommend
the standalone build instead), BBEdit, Keka, Cyberduck, UTM, LibreOffice. The pattern is consistent: a tool
that ships on the Store either never runs foreign code, or ships a trimmed edition next to a full
direct-download build.

## 3. Options

**(a) Full MAS build.** Not feasible. The core features are blocked by the sandbox, and the accepted
workarounds do not cover them. Rejected on App Review rules, not on effort.

**(b) MAS "lite" build.** Feasible but close to a different product. What could stay: the UI, a bundled
sandboxed agent or API-key chat, git and file editing inside user-picked folders (with bookmarks), preview of
bundled content, and possibly the local server with `network.server`. What must go: user-installed agent
CLIs, the terminal drawer and PTY sessions, dev servers, connectors that spawn commands, tunnels and
cloudflared download, self-update, and the open-at-login behaviour. Cost: a second build target, a second
entitlements and provisioning setup, a feature-flag layer in the daemon, review cycles, and Store-only
updates (1-7 days of review per release). Benefit: Store discovery and a frictionless install.

**(c) Stay with Developer ID + notarization (status quo, D19).** This already gives: a signed, notarized
DMG that opens without Gatekeeper warnings, in-app updates through Squirrel.Mac and `electron-updater`,
full feature set, no review, and our own release cadence. Cost: users download from GitHub or a website
instead of the Store, there is no Store discovery, and updates and refunds are ours to run. The repo already
supports this: `scripts/package/builder-config.mjs` takes `CSC_LINK`/`CSC_NAME` plus Apple credentials
for notarization, and today falls back to ad-hoc signing (D45).

**(d) A thin MAS companion (not researched in depth).** A small Store app that only talks to a Cadre daemon
over the network (Tailscale) needs just `network.client`. It would not spawn anything locally. This is a
new product surface, not a repackage, and is unverified here.

**Recommendation: (c).** The sandbox blocks exactly what makes Cadre useful, and the Store's benefits
(discovery, install) do not outweigh losing the agents, the terminal, git and remote access. If Store
presence matters later, (d) is the cheaper experiment than (b).

## 4. Checklist if MAS is pursued anyway

1. Enrol in the Apple Developer Program (the owner already has an account per D19).
2. Create an App ID for `APP_ID` with the App Sandbox capability.
3. Create certificates: Mac App Distribution (app) and Mac Installer Distribution (pkg). Create an Apple
   Development certificate too, for `mas-dev` testing.
4. Register the test Macs under Devices.
5. Create two provisioning profiles (App Store and Development) that include every entitlement used.
6. Add `build/entitlements.mas.plist` and `build/entitlements.mas.inherit.plist`; add `mas` and
   `masDev` to the generated config in `scripts/package/builder-config.mjs`.
7. Build with the repo's packaging entry point, `npm run package:mac -- mas-dev` (it builds, bundles and
   uses the desktop config), install it, and watch for sandbox violations in the log
   (`Console.app`, or run with `sandbox-exec` diagnostics). Expect agents, terminal, git, dev servers and
   tunnels to fail here. That result is the real answer to "is it possible".
8. Fix what can be fixed (repo bookmarks, bundled tools, `network.server` justification, login item,
   data migration into the container). Decide then whether the remaining app is worth shipping.
9. Build `npm run package:mac -- mas` to get `<App>-<version>.pkg`.
10. Create the app record in App Store Connect, with screenshots, description, privacy policy (5.1.1(i))
    and export-compliance answers (Electron uses AES, RSA, SHA and more).
11. Upload with Transporter, or `xcrun altool --upload-app -f <pkg> -t macos`. Notarization is not needed.
12. Submit for review with notes: a demo video of every entitlement-backed feature, a test account, and a
    plain explanation of why `network.server` and folder access are needed. Review takes 1-7 days.

## Sources

- Electron, Mac App Store Submission Guide (certificates, MAS build, disabled `autoUpdater` and
  `crashReporter`, entitlements): https://www.electronjs.org/docs/latest/tutorial/mac-app-store-submission-guide
- Electron release v45.8.2 assets (MAS zips): https://github.com/electron/electron/releases/tag/v45.8.2
- electron-builder, Mac App Store (v26): https://www.electron.build/v26/docs/mas/
- electron-builder, Target Selection Guide: https://www.electron.build/docs/targets/
- Apple, App Sandbox: https://developer.apple.com/documentation/security/app-sandbox
- Apple, Accessing files from the macOS App Sandbox (security-scoped bookmarks):
  https://developer.apple.com/documentation/Security/accessing-files-from-the-macos-app-sandbox
- Apple, App Review Guidelines, 2.4.5, 2.5.2, 4.2.3: https://developer.apple.com/app-store/review/guidelines/
- Apple, TN3125 Inside Code Signing: Provisioning Profiles:
  https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles
- Apple, Certificates overview: https://developer.apple.com/support/certificates/
- Apple Developer Forums, child processes inherit the sandbox: https://developer.apple.com/forums/thread/123873
  and https://developer.apple.com/forums/thread/747499
- Apple Developer Forums, temporary-exception entitlements rejected:
  https://developer.apple.com/forums/thread/111046, https://developer.apple.com/forums/thread/852292,
  https://developer.apple.com/forums/thread/794326, https://developer.apple.com/forums/thread/823455
- Apple Developer Forums, `network.server` rejected as unjustified:
  https://developer.apple.com/forums/thread/841526
- Tailscale, three ways to run on macOS (Store variant is sandbox-trimmed):
  https://tailscale.com/docs/concepts/macos-variants
- Mac App Store vs direct downloads, 2026 study (which developer tools are on the Store):
  https://macappindex.com/blog/mac-app-store-vs-direct-downloads-2026-study
- Nova not on the Mac App Store (secondary source): https://blog.rottenwifi.com/6-best-text-editors-for-mac-in-2026-free-and-paid-picks/
- Commentary that Xcode is exempt from the rules it imposes (opinion, X post):
  https://x.com/krzyzanowskim/status/2098085508358287554
