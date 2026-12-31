# Phase 1 research summary (2026-12-08)

Sources are in the four files: [native mode](claude-native-mode.md) · [ACP agents](acp-agents.md) · [skills](skills.md) · [phone push](phone-push-tailscale.md). Nothing was tested with a real account, an iPhone or Windows.

**The design holds.** Native Claude mode works (approvals can come from our UI or phone), and iOS push over Tailscale should work and is free for personal use. What needs to change:

## Changes to decisions

| D | Change |
|---|---|
| D3, D4 | Kimi CLI is archived. Use its successor **Kimi Code** (`kimi acp`). Kimi memberships are for interactive personal use only. |
| D4 | Gemini CLI stopped serving free and AI Pro/Ultra accounts (2026-06-18). Add **Antigravity CLI** (`agy acp`) for them; Gemini CLI is for Code Assist Standard/Enterprise and API keys. |
| D13, D18 | A commercial or hosted app may not use Codex's ChatGPT login (app-server auth). Running Claude Code in a product requires Anthropic's Commercial Terms and its naming rules. Tailscale's free plan is non-commercial. |
| D22 | Keep, with a **strict PTY input gate**. In tests, pasted text + Enter with a dialog open **approved the command**, and text starting with `!` **ran as shell** without asking. Hooks are the event source; the transcript format is internal. API-key ACP: launch with `--hide-claude-auth`. |
| D5 | Nested sub-agents are visible for Claude and Codex only. Kimi, Gemini and Antigravity show a flat or single tool call. |
| D9 | No agent mode matches exactly (Codex runs sandboxed shell unasked, Claude auto-runs `rm`/`mv` in scope, Kimi and Gemini fetch web unasked). Needs a per-agent table and honest UI wording. |
| D23, D24 | Inject the hub over stdio for ACP agents and `--mcp-config` with `alwaysLoad` for native Claude. Few small tools. Codex sub-agents cannot reach it. **Enforce spawn approval in the daemon.** Treat agent-to-agent text as untrusted; deliver it to native Claude by a wake-up hook, not the keyboard. |
| D26 | All CLIs read SKILL.md, so **drop the `list_skills`/`get_skill` fallback**. Canonical `.agents/skills`; link per skill into `.claude/skills` only (junctions on Windows). A repo skill's `allowed-tools` pre-approves tools in Claude: flag it. |
| D6, D7, D27 | (web app removed, see D124) iOS has no approve/deny buttons on notifications: tapping opens the app, which needs Tailscale on. Use Declarative Web Push and re-check the subscription at each launch. |
| D2, D17 | (web app removed, see D124) The installed iOS app does not share Safari's storage: **pair inside the installed app**. |
| D11, D14, D21 | Dev preview on its own origin; `tailscale serve` in the foreground; a hostname change means reinstall, re-pair, resubscribe. |

**Not covered:** D29–D31 were added while this ran. D30's usage strip needs its own research. One lead: Claude's status line input has 5-hour and 7-day limits and context % ([docs](https://code.claude.com/docs/en/statusline)), but a status line we pass would likely replace the user's own.

Key terms sources: [Anthropic](https://code.claude.com/docs/en/legal-and-compliance) · [Codex](https://learn.chatgpt.com/docs/app-server) · [Gemini transition](https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/) · [Antigravity](https://antigravity.google/terms) · [Kimi](https://www.kimi.com/code/docs/en/kimi-code/community-guidelines.html) · [Tailscale pricing](https://tailscale.com/pricing).

## Open questions for the owner

1. Google in v1: Antigravity, Gemini CLI (enterprise/API key), or both?
2. Will the app ever be sold? It decides the Codex login and Tailscale wording.
3. May onboarding edit users' CLI config files (skills links, instruction files)?

## Ask vendors

- Anthropic: are hub-spawned or agent-messaged sessions OK on Pro/Max? Does a launcher need the Commercial Terms, and does `--hide-claude-auth` count as restricting auth?
- OpenAI: may a free local app drive `codex-acp` with the user's ChatGPT login?
- Moonshot and Google: do agent-spawned sessions count as non-interactive or unattended use?

## Spikes before relying on this

1. Native mode on a real subscription and on Windows (ConPTY), including detecting dialogs that no hook announces.
2. Hub injection per ACP agent with real accounts.
3. iPhone push and pairing ([checklist](phone-push-tailscale.md#device-test-checklist-real-iphone-current-ios)).
4. Windows skill junctions from the MSIX build.
