# Integrations

An integration is an MCP server the user connected in Cadre. Agents use it in chats and in
automations. Its name is its own name in Cadre, and that name is what an automation picks.

Claude Code's own plugins are a different thing. They and their skills are read for Skills &
guidance and are not integrations.

## Where they are

**Settings → Integrations** holds the connected servers. Every row has one switch and, when the
server is on, its state. **Add** opens the setup dialog for a new server, **Connect** does the same
for a service from the catalog, and **Import** reads the servers the user's agents already use.

## One switch

The switch is the whole state of a server. On, it is available to new chats and to automations.
Off, it is used by neither. There is no second switch for automations.

The switch moves at once and is saved behind it. Several quick taps are settled by one more save,
and a failed save puts the switch back where it was.

## The setup dialog

One dialog tests the setup and then saves what answered. The test runs first: the daemon connects
the way an agent would (an MCP handshake, then the tool list) and answers in plain words. A server
that answers is saved with the settings that answered. A disabled draft saves off without contacting the server. Editing after a test asks for a new test.

A service from the catalog only asks for its key; its address is known. A server the user adds
asks for a name, the transport, an address or a command, and the keys to send.

A server that needs a browser sign-in has none of this: an agent sets it up in a chat and the user
approves it there.

## A refused key

A server that turned its key away is marked. The list then asks for a new key instead of showing a
state, and an automation that uses that server does not start.

## Import

**Import** reads Codex `config.toml`, Claude `.claude.json` and `.mcp.json`, and Gemini
`settings.json`, including the selected project's configuration when there is one. Discovery does
not run commands and does not edit the original files.

A copy whose name or address matches an installed server is reviewed first: open the installed
setup, or give the copy another name. Review each copy, enter the omitted values and test the
connection before saving an enabled integration. Discovered drafts leave out saved credential values, arbitrary arguments,
executable paths and URLs that may carry credentials.

## Rules

- A command that chains commands or installs something (`npm i -g`, `brew install`, `curl` …) is
  refused as a start command. Run it once in a terminal instead (D72).
- Credential values stay in the daemon. Clients get the names of the environment variables and the
  headers, never their values.
- A saved key belongs to the server it was reviewed with. Cadre never writes a CLI's own
  configuration, and never sends a key to another address.
- A chat's explicit selection limits the servers it can use, including a selection of none. An
  automation has one optional integration: the run gets every integration that is on, and starts
  with the picked one.
- The phone shows a server's configured or off state only.

## The file

`connectors.json` (mode 0600 on Unix) holds the servers with their environment and header values.
One writer holds `connectors.json.lock` across the read and the write. The `npm run connectors`
command edits the same file, and every agent launch reads it directly. The desktop reports read errors with Retry. Phone lists and launches fall back to an empty list.

## Old files

A file from before D130 is upgraded when it is read (`legacy.ts`). A second switch, for automations,
becomes the one `enabled` switch, and a server that came with a plugin becomes an ordinary
integration with its key, when the reviewed server still matches. A plugin's own instructions and
skills are not carried over.
