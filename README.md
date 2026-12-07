# BB Plugins

A collection of plugins for [BB](https://getbb.app).

## Plugins

- `bell`
- `global-prompt` (edit the global and per-project `AGENTS.md` that bb appends to every agent's system prompt)
- `mcp-hub` (one MCP server list for every harness)
- `skills-manager` (skill inventory grouped by owner, with editing and registry access)
- `mise`
- `no-voice` (turns voice input off and removes the microphone button)
- `pi`
- `plain-copy` (copying selected timeline text yields plain text instead of Markdown)
- `usagi` (connects to [bgwastu/usagi](https://github.com/bgwastu/usagi))
- `web-push` (real Web Push notifications for browsers and phones, with the tab closed)

## Install

Install a plugin from this repository:

```sh
bb plugin install git:https://github.com/bgwastu/bb-plugins.git@main --plugin plain-copy
```

Replace `plain-copy` with another plugin ID to install a different plugin.

## Update

```sh
bb plugin outdated
bb plugin update <plugin-id>
```
