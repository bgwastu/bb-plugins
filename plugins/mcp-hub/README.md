# bb-plugin-mcp-hub

Connect MCP servers to BB - local stdio processes and remote endpoints, on
OAuth, a bearer token or custom headers - and use their tools in every thread.
The same catalog is available to other agents through one token-authenticated
Streamable HTTP endpoint.

Every MCP tool is registered as an ordinary BB agent tool under the name
`<server>_<tool>`. There is no `mcp_call` front door: the model sees
`linear_create_issue`, calls it like any other tool, and the result comes back
in the same shape a native tool returns.

## Two surfaces

**The MCP page** shows server status, tool counts, and global switches. Filter
by name or status, then open a server for its connection details, searchable
tools, and recent calls.

**The MCP button in the composer** shows the number of connected servers. Open
it to refresh tools, see server status, or change the global switches. On
compact composers, open **MCP servers** from the plus menu.

## One switch per server

A server is on or off for everyone. There is no per-thread or per-project
selection to reconcile: the switch in the popup and the switch on the page
write the same row, and the next session a thread builds uses whatever is on
then. Within a server, individual tools have the same kind of switch.

New tools arrive **on**. The provider cap is 256 tools per session; past it the
selection is clamped and the page says so.

The page estimates the context size of the tool definitions currently offered
to agents, with a per-server total and an estimate for each tool in its detail
view. It serializes each tool's registered name, description and input schema,
then uses roughly four UTF-8 bytes per token. This is a planning estimate, not
provider token accounting: tokenizers and request formatting vary, and it does
not include prompts, conversation history, other MCP sources or tool results.
The total follows the active server/tool switches and the 256-tool cap.

Turning something **off** blocks calls immediately, including from sessions
that already received the tool. New sessions receive tools from enabled
servers after BB has connected and read their catalogs. Cached tools remain
visible in settings during a connection failure. The composer applies its
switch changes to the current thread automatically. BB releases the session
after any active turn finishes, so the next message uses the updated tools.
Releasing a session also stops work that the agent left running in it, such
as background shells or subagents.

## One endpoint for other agents

MCP Hub serves its enabled tools at
`/api/v1/plugins/mcp-hub/http/mcp`. Configure an agent's remote MCP transport
to use that URL with the `x-bb-plugin-token` header. Run
`bb plugin token mcp-hub` to print the token. The endpoint requires HTTPS,
except for loopback addresses, and checks same-origin requests when an Origin
header is present.

The endpoint reads the same server/tool switches as BB's native tool surface,
uses the same schema validation and execution path, and records calls in the
same history. It publishes tools in pages of 100. It is stateless and does not
send server-initiated notifications; clients read the latest tool list when
they reconnect or refresh it.

Provider-native MCP configuration is still provider-owned. Add this endpoint
to a provider and disable its duplicate native servers using that provider's
settings. MCP Hub never edits provider config files.

## Errors are answers, not dead connections

A JSON-RPC error is the server doing its job. A `-32602 Invalid params` reply
used to drop the client - and, for stdio, kill the child process other threads
were still calling. Now:

- **Arguments are checked against the tool's own schema before the call.** A
  bad argument names the field and the tool is not called at all.
- **Protocol errors travel back as tool errors**, with the server's code and
  message, and the connection stays open.
- **Tool calls have a two-minute deadline and are never replayed.** The
  `readOnlyHint` annotation comes from the remote server, so it cannot make an
  automatic retry safe. A timed-out call may have completed; the connection is
  kept open, and the result says not to assume it failed.
- **A 401 is recorded against the server** and shown on the row, in
  `bb mcp-hub list`, and through `bb plugin list` (`needs-configuration`),
  instead of only in a log line.

Results keep everything the server sent: text, images, resources, and
`structuredContent` alongside text - which the old translation dropped.

## Connections

One live client per server, opened lazily by a tool call or by the background
service at load, never on the plugin load path. State is `idle`, `connecting`,
`ready`, `needs-auth` or `failed`, with the last error and last-seen time.

- **Stdio**: a child process per server in its own process group, `PATH`
  resolved the way a login shell would, stderr captured into a bounded tail so
  a failure is legible in the panel. Killing it signals the whole group, so an
  `npx` wrapper cannot leave grandchildren behind.
- **HTTP**: Streamable HTTP first, with one SSE fallback - enough servers still
  speak only the older protocol. Auth headers are attached per request.
- **Refresh tools** rereads the tool list. Discovery makes one new connection
  attempt if an HTTP session expires. **Reconnect** explicitly replaces the
  connection before reading the list.
- **`tools/list_changed`** queues a refresh for that server. BB keeps the last
  successful tool list and reports the failure when a refresh fails.
- **A plugin reload is not needed for a selection change.** A changed schema is
  advertised to the next session through the selection's `parameters` override;
  only a changed *description* waits for the next reload, and nothing breaks
  meanwhile.

## Signing in

OAuth is the MCP SDK's own client - discovery, dynamic registration, PKCE,
refresh and the resource indicator - not a hand-rolled flow. This plugin
supplies what the SDK cannot know:

- **The redirect URI**, built from the origin the browser is on when Connect is
  pressed. Not from `bb.server.loopbackBaseUrl`, which is `127.0.0.1` and
  therefore nowhere at all for a browser on another machine.
- **Where credentials live**: one 0600 JSON file next to the plugin database,
  never in SQLite and never in an RPC response. A corrupt file means "sign in
  again", not a failed load.
- **A hand-registered client**, per server, for providers that do not support
  dynamic registration, with its scopes and secret.

The redirect lands on the **panel**, at
`<origin>/plugins/mcp-hub/mcp-hub/oauth/callback`, not on the plugin's public
HTTP route: BB Connect answers `/api/...` with 401 and a login page, which
throws the authorization code away, while a panel URL is an ordinary app URL.
The code is then exchanged over the panel's authenticated `oauth_resolve` /
`oauth_complete` RPC.

## Provider MCP sources

MCP Hub registers connected servers as ordinary BB agent tools and also
publishes them through the plugin endpoint above. The separate `bb mcp`
endpoint lets external clients control BB; it does not publish the servers
connected here.

BB currently exposes Claude Code, Codex, Pi, and Antigravity CLI as providers.
Each provider can also load MCP tools from its own account or configuration:

| Provider | Provider-native MCP source | How to use the BB endpoint |
| --- | --- | --- |
| Claude Code | Connectors attached to the signed-in claude.ai account, plus user and project MCP config | Add the endpoint as an HTTP server. BB disables claude.ai account connectors by default for Claude Code threads started by BB with `ENABLE_CLAUDEAI_MCP_SERVERS=false`; user and project servers can still load. Claude Code's `--strict-mcp-config` can restrict loaded servers, but this plugin cannot pass provider launch flags. See [Claude Code environment variables](https://code.claude.com/docs/en/env-vars) and [MCP configuration](https://code.claude.com/docs/en/mcp). |
| Codex | ChatGPT app/connector integrations and MCP servers in `config.toml` | Add the endpoint as a remote HTTP server. Codex app integrations and configured `mcp_servers` remain separate provider settings. See [Codex configuration](https://developers.openai.com/codex/config-reference) and [MCP servers](https://developers.openai.com/codex/mcp). |
| Pi | User `~/.pi/agent/mcp.json`, project `.pi/mcp.json`, and extension-registered servers | Add the endpoint as an HTTP server. Pi's `--no-mcp` flag can disable native servers for one run, but this plugin cannot pass provider launch flags. See [Pi MCP servers](https://docs.pi.dev/latest/mcp). |
| Antigravity CLI | Global `~/.gemini/config/mcp_config.json`, workspace `.agents/mcp_config.json`, and plugin MCP servers | Add the endpoint as an HTTP server. Provider-native servers remain configured separately. See [Antigravity MCP configuration](https://antigravity.google/docs/mcp/). |

The endpoint lets each provider use the Hub as its single configured source.
It does not silently remove servers from provider settings. Automatically
enforcing an exclusive MCP source inside BB-managed provider launches needs BB
core support for per-provider arguments or isolated MCP configuration; that
code is not part of this plugin repository.

## Upgrading from 0.1

`src/storage/legacy.ts` imports the old tables once - servers, their tools,
OAuth grants, dynamically registered clients, headers and environment - and
moves credentials into the secrets file. It runs on the first load after the
upgrade and records that it ran, so deleting every server later cannot
resurrect the old list. The old tables are left in place as a fallback.

## Layout

- `server.ts` - wiring only: migrations, the one-time import, the stack
  (store -> connections -> tool surfaces -> hub), and the four surfaces.
- `src/storage/` - `schema.ts` (append-only migrations), `store.ts` (servers,
  tools, call log), `secrets.ts` (0600 file), `legacy.ts` (the import).
- `src/mcp/` - `stdio.ts`, `http.ts`, `connection.ts`, `execute.ts`,
  `validate.ts`, `content.ts`, `oauth.ts`, `naming.ts`.
- `src/server/` - `hub.ts` (the domain layer), `selection.ts`, `tools.ts`,
  `endpoint.ts` (authenticated MCP gateway), `rpc.ts`, `cli.ts`, `services.ts`,
  `provider-env.ts`, `log.ts`.
- `src/ui/` - `panel.tsx`, `server-form.tsx`, `server-detail.tsx`,
  `tool-test.tsx`, `footer.tsx`, `data.ts`, `rpc.ts`.
- `contract.ts` - the RPC contract both sides compile against.
- `skills/mcp-hub/SKILL.md` - what agents are told.

## CLI

```sh
bb mcp-hub                          # servers, status, tool counts
bb mcp-hub list --tools             # and every tool
bb mcp-hub sync <server>            # reread one server's tools
bb mcp-hub test <server>            # connect and report what it answers
bb mcp-hub call <server> <tool> --args '{"query":"x"}'
```

## Development

```bash
npm install
npm run verify   # lint, typecheck, build
bb plugin install . --yes
bb plugin reload mcp-hub
```

`npm run verify` must pass before a commit. `bb plugin build` writes
`dist/server.js`, `dist/app.js`, and `dist/app.css`.
