# Cadre plugins

A `cadre-plugin.json` file describes one shareable package. A plugin can supply instructions, text skills and one optional MCP server. Installation applies to this computer. Only install packages from sources you trust. Publishers identify themselves and Cadre does not verify signatures.

## Import a standalone server

Open **Settings → Integrations → Import**. Cadre reads Codex `config.toml`, Claude `.claude.json` and
`.mcp.json`, and Gemini `settings.json`, including the selected project's configuration when available.
Discovery does not run commands or edit the original files. Open an existing setup or rename the copy
when a name or endpoint matches an installed server, including one owned by a plugin.

Review each copy, enter omitted values and select **Test connection** before saving. Discovered drafts
omit saved credential values, arbitrary arguments, executable paths and URLs that may contain credentials.
**Add manually** accepts an address, command, JSON or Codex-style TOML MCP table. New or restarted sessions
receive enabled servers for supported transports. Opening settings never probes a server.
Open a standalone server in **Installed** to set **Chats** and **Automations** independently. Automation
access starts off. Changing the server name, target, command or credentials clears that grant, and a server
that cannot be started (a setup line saved by an older build) is never offered to automations. A chat's
explicit selection limits the servers it can use, including a selection of none. Automation drafts use
only their chosen server, if any. Bundled servers are available to chats only. Phone Account shows their configured or off state.

## Install, edit and remove

1. Open **Settings → Integrations → Discover → Plugins**. Review **Release kit** for a GitHub example, or select **Create a Cadre plugin** to edit the local template or paste a complete manifest.
2. Select **Review plugin**. Verify the publisher, instructions, requirements and destination. Use **Skills & guidance** to read bundled skills, then **Back to plugin** to continue. Requirements are informational. Cadre runs no installer.
3. For an MCP server, select **Set up plugin**. Enter the complete header value when required, such as a token prefixed with `Bearer ` for a service that uses bearer authentication. **Test connection** sends the value to the displayed endpoint. Cadre refuses redirects during this test. If a server without a header requires interactive sign-in, complete that in the agent.
4. Select **Install plugin**. Open **Installed → Plugins** to check the connection, replace a credential, copy the portable JSON or use the package as a template. A copy needs its own plugin ID, server name and credentials.
5. For updates, select **Edit or update**. Edit or paste a newer manifest with the same ID. Check the version comparison and supply credentials again. The editor keeps existing bundled skills outside the prefilled text. Supplying `skills` replaces them, including `[]` to remove them. **Copy cadre-plugin.json** includes the complete skill definitions.
6. **Remove** deletes the package, its saved credential and bundled server together. Restart running agents to pick up changes. Existing conversation history and provider-side credentials remain. Revoke a token with its issuer when appropriate.

## Version 1 manifest

This example works without a server or token.

```json
{
  "schemaVersion": 1,
  "id": "review-kit",
  "name": "Review kit",
  "version": "1.0.0",
  "author": "Local",
  "description": "Review a change before opening a pull request.",
  "requires": [],
  "instructions": "When reviewing changes, include file references.",
  "skills": [
    {
      "name": "review-diff",
      "description": "Check a diff for regressions.",
      "instructions": "Trace the changed code to its callers. Suggest one test for each uncovered risk."
    }
  ],
  "mcpServers": []
}
```

All fields above are required in a portable file. Use `""` for no instructions and `[]` for empty lists. Include at least one contribution. IDs and skill names use lowercase letters, digits and single hyphens between words, up to 64 characters. Use a numeric three-part release version, with no prefixes, prereleases or leading zeroes. A package can include up to eight named skills and eight requirements. The combined limit is 32 installed packages, 12,000 characters of rendered guidance and 32 MCP servers including manual entries.

For a remote server put one object in `mcpServers`, for example

```json
{
  "name": "team-docs",
  "transport": "http",
  "url": "https://docs.example.org/mcp",
  "credential": "Authorization"
}
```

Use a unique server name across Cadre plugins and manual connectors. Supply a canonical HTTPS address without login details, query parameters, placeholders or fragments. The optional credential name is `Authorization` or `X-API-Key`. V1 accepts no scripts, file paths, local commands, custom setup steps or arbitrary header maps. **Treat every manifest field as public**, including URL paths and instruction text. Only enter secret values in the separate password field.

## How agents receive the package

Cadre reads one snapshot per agent launch. ACP agents receive HTTP servers when they advertise HTTP support. Claude native receives them through its session MCP configuration. The server and agent receive the configured header value. Credentialed health checks omit server-supplied names, tool lists and error bodies that might echo it.

Cadre includes instructions and skills as prompt text with the first regular message or delegated task after launch. A slash command, side question or background continuation leaves them available for the next regular message. Ask for a skill by its qualified name, such as `review-kit/review-diff`, or describe the task. This adds context to the conversation and the model decides how to use it. It creates no native slash commands, skill folders, links or provider configuration entries.

The daemon persists the optional `plugins` array in its private `connectors.json` alongside manual servers (mode 0600 on Unix). The shared writer checks the reviewed revision under the existing file lock before atomic replacement. An update, credential replacement or reinstallation issues a new revision. Stored keys are bound to the reviewed server definition. Manual connector commands cannot modify plugin servers. Use Settings for package edits. Share only the exported manifest.
