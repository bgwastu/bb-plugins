# bb-plugin-mcp-hub

Connect MCP servers to BB - local stdio processes and remote endpoints, on
OAuth, a bearer token or custom headers - and use their tools in every thread.

Every MCP tool is offered to agents under the name `<server>_<tool>`, or under
its own name when that already starts with the server's
(`COMPOSIO_SEARCH_TOOLS`). There is no `mcp_call` front door: the model sees `linear_create_issue`, calls it like
any other tool, and the result comes back in the same shape a native tool
returns. Codex and Claude Code get the tools from an MCP server named `hub` that
the plugin hosts, so they carry that prefix there
(`mcp__hub__linear_create_issue`). Other providers get ordinary BB agent
tools.

## Two surfaces

**The MCP page** shows server status, tool counts, and global switches. Filter
by name or status, then open a server for its connection details, searchable
tools, recent calls, and credentials.

**The MCP button in the composer** shows the number of connected servers. Open
it to refresh tools, see server status, or change the global switches. On
compact composers, open **MCP servers** from the plus menu.

## Credentials

A server's **Credentials** tab shows what BB stores for it, masked until you
press **Show**; **Copy** works without revealing the value.

- **OAuth**: the access token, when it expires, and whether it renews on its
  own. **Sign out** forgets the grant, and the server asks you to sign in again.
  **Switch account** signs out and starts a new sign-in right away. Signing out
  does not revoke the grant at the provider; remove BB MCP Hub from your
  connected apps there to do that.
- **Bearer token**: show, copy, change, or remove the token. Saving a new
  token reconnects the server.
- **Custom headers** and a local command's **environment variables**: each
  value can be shown or copied. The edit form loads stored rows, so you can
  change one value without typing the others again.

## One switch per server

A server is on or off for everyone. There is no per-thread or per-project
selection to reconcile: the switch in the popup and the switch on the page
write the same row. Within a server, individual tools have the same kind of
switch.

New tools arrive **on**. The provider cap is 256 tools per session; past it the
selection is clamped and the page says so.

The page estimates the context size of the tool definitions currently offered
to agents, with a per-server total and an estimate for each tool in its detail
view. It serializes each tool's registered name, description and input schema,
then uses roughly four UTF-8 bytes per token. This is a planning estimate, not
provider token accounting: tokenizers and request formatting vary, and it does
not include prompts, conversation history, other MCP sources or tool results.
The total follows the active server/tool switches and the 256-tool cap.

Agents receive tools from enabled servers after BB has connected and read
their catalogs. Cached tools remain visible in settings during a connection
failure.

## When a change reaches a running thread

Turning something **off** blocks calls immediately, in every session. What the
agent *sees* depends on whether it reads an MCP tool list again:

- **Claude Code** does, including in the middle of a turn.
- **Codex** does once its `mcp_tool_list_changed` feature is on. It is still
  marked as under development, and off by default. Run this on each machine
  that runs Codex; threads started afterwards use it:

  ```sh
  codex features enable mcp_tool_list_changed
  ```

- **Codex without that feature, and other providers,** have their session
  released when you send the next message, after any active turn and
  background agents finish. Releasing a session also stops work that the agent
  left running in it, such as background shells.

A Codex thread also keeps any BB tools it was created with by an earlier
version of this plugin, and the ones whose name has since changed no longer
run. Start a new thread to drop them.

Codex and Claude Code treat these as MCP tools under their own permission
rules. With full access nothing changes. In stricter modes a call may need your
approval, or be refused where BB cannot ask. Codex does not ask for tools the
server marks read-only.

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
- **A plugin reload is not needed for a selection change.** The `hub`
  server reads the current selection on every request and tells connected
  agents when it changes. For other providers, a changed schema is advertised
  through the selection's `parameters` override; only a changed *description*
  waits for the next reload, and nothing breaks meanwhile.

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

## Provider MCP controls

BB-launched agents get MCP Hub tools directly. The `hub` server answers
only the machine its thread runs on, with a session key made for that thread. The Claude Code connector switch
in plugin settings disables Claude.ai account connectors; it does not disable
servers from Claude user/project configuration. Other providers can still load
their own MCP sources alongside Hub tools. Enforcing one MCP source per
BB-launched provider requires provider-launch controls in BB.

MCP Hub tools are provided to agents launched by BB. Other clients use their
own MCP configuration.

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
  `thread-mcp.ts` (the `hub` server), `sessions.ts` (releases sessions that
  cannot update), `rpc.ts`, `cli.ts`, `services.ts`, `provider-env.ts`,
  `log.ts`.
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
npm test         # build, then the tests
bb plugin install . --yes
bb plugin reload mcp-hub
```

`npm run verify` must pass before a commit. `bb plugin build` writes
`dist/server.js`, `dist/app.js`, and `dist/app.css`.
