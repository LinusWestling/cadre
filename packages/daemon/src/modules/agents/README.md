# Agent backends

- `backend.ts`: the `AgentBackend` contract. Shared by every backend.
- `acp/` (W2): one generic ACP client (protocol v1) plus a small per-CLI table:
  launch command, auth notes, mode mapping, quirks. Covers claude-agent-acp (`--hide-claude-auth`),
  codex-acp, `agy acp`, `gemini --acp`, `kimi acp`, `mcode acp` and the four CLIs below.
- `claude-native/` (W3): real `claude` in a PTY, hooks over loopback HTTP, the PTY input gate,
  best-effort transcript reading. See docs/ARCHITECTURE.md "PTY input gate".

## Grok, Muse, Copilot and Vibe

| CLI | ACP over stdio | Sign in |
|---|---|---|
| [Grok Build](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/15-agent-mode.md) | `grok agent stdio` | `grok login` |
| [Muse Code](https://zed.dev/acp/agent/muse-code) | `muse acp` | `muse login` |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server) | `copilot --acp --stdio` | `copilot login` |
| [Mistral Vibe](https://docs.mistral.ai/vibe/code/cli) | `vibe-acp` | `vibe --setup` |

Use versions with ACP support. The CLI supplies the model catalog, effort options, session history
capabilities and any usage data over ACP. A successful handshake alone leaves login status unknown.
Cadre offers Ask for Grok, Muse and Copilot. The CLI decides which actions prompt, and Cadre passes
those requests to the user. For Vibe, Cadre maps Ask, Accept edits and Yolo to the
[approval policies](https://github.com/mistralai/mistral-vibe/blob/main/tests/core/agents/test_approval_policies.py)
`ask`, `accept-edits` and `auto-approve`. Vibe's agent selector is independent of these policies.

## MiniMax Code

[MiniMax Code](https://github.com/MiniMax-AI/minimax-code#quick-start) is the official harness. Install
`@minimax-ai/code` via npm or use the official installer, which puts `mcode` in `~/.minimax-code/bin` on macOS and Linux.
MiniMax's installation guide lists those two options and release archives. Run `mcode login --region global`
for a Global account or `mcode login --region cn` for a mainland China account.

`mcode acp` uses ACP v1 over stdio. The CLI keeps `config.yaml`, authentication and sessions under
`~/.minimax` by default. It also supports named profiles (`~/.minimax-<profile>`) and the
`MINIMAX_DATA_DIR` / `MAVIS_DATA_DIR` overrides. Cadre checks sign-in through the CLI's authenticated
`session/list`. Cadre's sign-in button uses the Global terminal method.
[Installation and data directories](https://github.com/MiniMax-AI/minimax-code/blob/main/docs/installation.md).

The ACP catalog varies by account and configuration. It includes IDs such as `minimax/MiniMax-M4`,
`minimax/MiniMax-M3.1-Flash` and variant-qualified IDs such as `minimax/MiniMax-M3#thinking`. Cadre
reads the `model` and `thought_level` controls from the catalog and uses their advertised values.
MiniMax exposes Default and Plan as session modes. Ask, Auto and Full access are separate
process-local permissions. Auto can approve more than edits. MiniMax uses the ordinary hub delegation
rules. [ACP server](https://github.com/MiniMax-AI/minimax-code/blob/main/packages/tui/src/acp/agent.ts)
· [ACP catalog examples](https://github.com/MiniMax-AI/minimax-code/blob/main/packages/tui/test/unit/acp-model-catalog.test.ts).
