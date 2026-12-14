import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import {
  createFakePluginHost, makeMessageDispatchHookContext, makePluginAgentConfigurationContext,
  makeQueueEntry, makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin from "../dist/server.js";

const echo = {
  name: "echo", description: "Echo a message",
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
};
const ctx = (id, provider = "codex") =>
  makePluginAgentConfigurationContext({ thread: { id }, provider: { id: provider } });
const machine = { kind: "machine", hostId: "host-test" };

async function fixture(t) {
  const state = { tools: [echo], calls: [], stops: [], tasks: [], status: "idle" };
  const upstream = createServer(async (req, res) => {
    Object.assign(state, { path: req.url, apiKey: req.headers["x-api-key"] });
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.flushHeaders();
      state.stream = res;
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    const { id, method, params } = JSON.parse(body);
    if (id === undefined) return res.writeHead(202).end();
    let result;
    if (method === "initialize") {
      result = {
        protocolVersion: "2025-11-25", capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "fixture", version: "1" },
      };
    } else if (method === "tools/list") {
      await state.hold;
      result = { tools: state.tools };
    } else {
      state.calls.push(params);
      result = { content: [{ type: "text", text: "ok" }] };
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const { bb, harness: h } = createFakePluginHost({
    pluginId: "mcp-hub", agentSkillIds: ["mcp-hub"], experimental_declaredIconNames: ["mcp"],
    sdk: {
      threads: {
        get: ({ threadId }) => makeThreadResponse({ id: threadId, environmentId: "env", status: state.status }),
        experimental_backgroundTasks: { list: () => ({ backgroundTasks: state.tasks }) },
        stop: ({ threadId }) => {
          state.stops.push(threadId);
          return { progress: "complete", status: "idle" };
        },
      },
    },
  });
  t.after(async () => {
    await h.dispose();
    upstream.closeAllConnections();
    upstream.close();
  });
  await plugin(bb);
  const add = () => h.callRpc("server_create", {
    name: "Demo", url: `http://127.0.0.1:${upstream.address().port}/mcp`,
    transport: "http", auth: "none", enabled: true, args: [], connect: true,
  });
  const dispatch = (id, options = {}) => h.registrations.hooks["message.dispatch"](makeMessageDispatchHookContext({
    thread: { id, status: "idle", environmentId: "env", ...options.thread },
    attempt: options.attempt ?? "start-turn", queuedMessages: options.queuedMessages ?? [],
  }));
  async function queue(id) {
    const entry = makeQueueEntry({
      threadId: id, waitingOn: { kind: "plugin", pluginId: "mcp-hub", reason: "Refreshing" },
    });
    const { errors } = await h.emitThreadEvent("message.queued", { entry });
    assert.deepEqual(errors, []);
    return entry;
  }
  return { h, state, dispatch, queue, add };
}

function request(h, headers, method, params = {}, caller = machine) {
  return h.fetchHttp("POST", "/thread-tools", {
    experimental_caller: caller,
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

async function list(h, headers) {
  const response = await request(h, headers, "tools/list");
  assert.equal(response.status, 200);
  return (await response.json()).result.tools;
}

/** The notification stream a client holds open, as a count of list changes. */
async function listen(h, headers) {
  const response = await h.fetchHttp("GET", "/thread-tools", {
    experimental_caller: machine, headers: { accept: "text/event-stream", ...headers },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  assert.match(response.headers.get("cache-control"), /no-transform/);
  let text = "";
  const closed = (async () => {
    for await (const chunk of response.body) text += new TextDecoder().decode(chunk);
  })();
  return { closed, changes: () => text.split("notifications/tools/list_changed").length - 1 };
}

test("Codex lists and calls direct tools through a machine-bound session, with live switches", async (t) => {
  const { h, state, add } = await fixture(t);
  assert.equal((await add()).error, null);
  assert.deepEqual((await h.resolveAgentConfiguration(ctx("a"))).tools, []);
  const [server] = await h.experimental_resolveMcpServers(ctx("a"));
  assert.equal(server.name, "hub");
  const { headers } = server;
  assert.deepEqual((await h.experimental_resolveMcpServers(ctx("a")))[0].headers, headers);
  const initialized = await request(h, headers, "initialize", {
    protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "client", version: "1" },
  });
  assert.equal(initialized.headers.get("mcp-session-id"), "a");
  assert.deepEqual((await initialized.json()).result.capabilities.tools, { listChanged: true });
  assert.deepEqual((await h.resolveAgentConfiguration(ctx("c", "claude-code"))).tools, []);
  assert.equal((await h.experimental_resolveMcpServers(ctx("c", "claude-code")))[0].name, "hub");
  assert.equal((await h.fetchHttp("GET", "/thread-tools", { experimental_caller: machine })).status, 403);
  assert.equal((await request(h, {}, "tools/list")).status, 403);
  assert.equal((await request(h, headers, "tools/list", {}, { kind: "machine", hostId: "other" })).status, 403);
  assert.equal((await request(h, { ...headers, origin: "https://example.org" }, "tools/list")).status, 403);
  assert.deepEqual((await list(h, headers)).map((tool) => tool.name), ["demo_echo"]);
  const call = async (args) => (await (await request(h, headers, "tools/call", {
    name: "demo_echo", arguments: args,
  })).json()).result;
  assert.equal((await call({ text: 2 })).isError, true);
  assert.equal((await call({ text: "hi" })).content[0].text, "ok");
  assert.equal((await h.callRpc("calls", { serverId: "demo", limit: 5 })).calls[0].threadId, "a");
  await h.callRpc("tool_enabled", { names: ["demo_echo"], enabled: false });
  assert.deepEqual(await list(h, headers), []);
  assert.equal((await call({ text: "blocked" })).isError, true);
  assert.equal((await h.callAgentTool("demo_echo", { text: "blocked" })).isError, true);
  assert.deepEqual(state.calls, [{ name: "echo", arguments: { text: "hi" } }]);
  await h.emitThreadEvent("thread.archived", { thread: makeThreadResponse({ id: "a" }) });
  assert.equal((await request(h, headers, "tools/list")).status, 403);
});

test("editing a server reconnects with the new settings and keeps what was left alone", async (t) => {
  const { h, state, add } = await fixture(t);
  await add();
  const [before] = (await h.callRpc("snapshot", {})).servers;
  const edit = (changes) => h.callRpc("server_update", {
    id: before.id, name: "Renamed", url: `${before.url}?v=2`, transport: "http", auth: "headers",
    enabled: true, args: [], connect: true, ...changes,
  });
  const saved = async () => {
    const { servers: [server], tools } = await h.callRpc("snapshot", {});
    const { headers } = await h.callRpc("server_credentials", { id: before.id });
    return [server.name, server.url, server.state, headers, state.path, state.apiKey, tools.map((tool) => tool.name)];
  };

  assert.equal((await edit({ headers: { "x-api-key": "first" } })).error, null);
  assert.deepEqual(await saved(),
    ["Renamed", `${before.url}?v=2`, "ready", { "x-api-key": "first" }, "/mcp?v=2", "first", ["demo_echo"]]);
  // The form leaves out credentials nobody touched.
  assert.equal((await edit({ name: "Again" })).error, null);
  assert.deepEqual((await saved()).slice(0, 4), ["Again", `${before.url}?v=2`, "ready", { "x-api-key": "first" }]);
  assert.equal((await edit({ headers: { "x-api-key": "second" } })).error, null);
  assert.equal(state.apiKey, "second");
});

test("changes outside the popup reach each affected thread once on its next turn", async (t) => {
  const { h, state, add, dispatch, queue } = await fixture(t);
  const other = ctx("b", "pi");
  await h.resolveAgentConfiguration(ctx("a"));
  await h.resolveAgentConfiguration(other);
  await add();
  assert.deepEqual(state.stops, []);
  for (const id of ["a", "b"]) {
    assert.equal((await dispatch(id)).action, "wait");
    await Promise.all([queue(id), queue(id)]);
    assert.equal((await dispatch(id)).action, "proceed");
  }
  assert.deepEqual(state.stops, ["a", "b"]);
  assert.equal(h.recheckCount, 2);
  await h.resolveAgentConfiguration(ctx("a"));
  const [server] = await h.experimental_resolveMcpServers(ctx("a"));
  assert.equal((await h.resolveAgentConfiguration(other)).tools[0].name, "demo_echo");
  assert.deepEqual(await h.experimental_resolveMcpServers(other), []);
  await h.callRpc("refresh_tools", {});
  await h.runSchedule("catalog-refresh");
  assert.equal((await dispatch("a")).action, "proceed");
  await h.callRpc("tool_enabled", { names: ["demo_echo"], enabled: false });
  assert.equal((await dispatch("a")).action, "wait");
  await queue("a");
  assert.equal((await request(h, server.headers, "tools/list")).status, 403);
  // Still connected with everything off, so turning a tool on can reach it.
  const [renewed] = await h.experimental_resolveMcpServers(ctx("a"));
  assert.notDeepEqual(renewed.headers, server.headers);
  assert.deepEqual(await list(h, renewed.headers), []);
  assert.deepEqual((await h.resolveAgentConfiguration(other)).tools, []);
  assert.equal((await dispatch("b")).action, "wait");
  await h.callRpc("tool_enabled", { names: ["demo_echo"], enabled: true });
  assert.equal((await dispatch("b")).action, "proceed");
  await h.callRpc("server_remove", { id: "demo" });
  assert.equal((await dispatch("b")).action, "wait");
});

test("a connected agent hears about switches and is not restarted", async (t) => {
  const { h, state, add, dispatch, queue } = await fixture(t);
  state.tools = [echo, { ...echo, name: "peek", annotations: { readOnlyHint: true } }];
  await add();
  await h.resolveAgentConfiguration(ctx("a"));
  const [{ headers }] = await h.experimental_resolveMcpServers(ctx("a"));
  const names = async () => (await list(h, headers)).map((tool) => tool.name);
  const toggle = (enabled) => h.callRpc("tool_enabled", { names: ["demo_echo"], enabled });
  assert.deepEqual((await list(h, headers)).map((tool) => tool.annotations), [undefined, { readOnlyHint: true }]);
  const stream = await listen(h, headers);
  const told = (count) => t.waitFor(() => assert.equal(stream.changes(), count), { timeout: 2000 });

  await toggle(false);
  await told(1);
  assert.deepEqual(await names(), ["demo_peek"]);
  assert.equal((await dispatch("a")).action, "proceed");

  // Sent before the new list is read: the message waits for the read.
  await toggle(true);
  await told(2);
  assert.equal((await dispatch("a")).action, "wait");
  const waiting = queue("a");
  assert.deepEqual(await names(), ["demo_echo", "demo_peek"]);
  await waiting;
  assert.equal((await dispatch("a")).action, "proceed");

  // Off and on again around a slow read must not swallow the next change.
  await toggle(false);
  await told(3);
  await toggle(true);
  assert.deepEqual(await names(), ["demo_echo", "demo_peek"]);
  await toggle(false);
  await told(4);
  assert.deepEqual(state.stops, []);

  // One that never reads it (Codex without mcp_tool_list_changed) is released.
  await queue("a");
  assert.deepEqual(state.stops, ["a"]);
  await stream.closed;
});

test("a running agent keeps its session across a plugin reload", async (t) => {
  const { h, add } = await fixture(t);
  await add();
  const [{ headers }] = await h.experimental_resolveMcpServers(ctx("a"));
  assert.equal((await list(h, headers)).length, 1);
  await h.callRpc("tool_enabled", { names: ["demo_echo"], enabled: false });
  const next = (await h.reload(plugin)).harness;
  t.after(() => next.dispose());
  const stream = await listen(next, headers);
  await t.waitFor(() => assert.equal(stream.changes(), 1), { timeout: 2000 });
  assert.deepEqual(await list(next, headers), []);
  assert.deepEqual((await next.experimental_resolveMcpServers(ctx("a")))[0].headers, headers);
});

test("discovery completes before a new turn and a server notification replaces the schema", async (t) => {
  const { h, state, add, dispatch, queue } = await fixture(t);
  await add();
  await h.callRpc("server_enabled", { id: "demo", enabled: false });
  await h.resolveAgentConfiguration(ctx("a"));
  const hold = Promise.withResolvers();
  state.hold = hold.promise;
  await h.callRpc("server_enabled", { id: "demo", enabled: true });
  assert.equal((await dispatch("a")).action, "wait");
  await queue("a");
  assert.deepEqual(state.stops, []);
  hold.resolve();
  await h.callRpc("refresh_tools", { id: "demo" });
  assert.equal((await dispatch("a")).action, "wait");
  await queue("a");
  assert.deepEqual(state.stops, ["a"]);
  await h.resolveAgentConfiguration(ctx("a"));
  const [{ headers }] = await h.experimental_resolveMcpServers(ctx("a"));
  state.tools = [{ ...echo, description: "Changed", inputSchema: { type: "object", properties: { x: { type: "number" } } } }];
  state.stream.write('event: message\ndata: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n');
  // Another session does the polling, so "a" stays on the list it started with.
  const [watcher] = await h.experimental_resolveMcpServers(ctx("w"));
  await t.waitFor(async () => assert.match((await list(h, watcher.headers))[0]?.description, /^Changed/), { timeout: 3000 });
  assert.deepEqual((await list(h, watcher.headers))[0].inputSchema, state.tools[0].inputSchema);
  assert.notDeepEqual(watcher.headers, headers);
  assert.equal((await dispatch("a")).action, "wait");
  await queue("a");
  await h.resolveAgentConfiguration(ctx("a"));
  state.tools = [];
  assert.equal((await h.runCli(["sync", "demo"])).exitCode, 0);
  assert.equal((await dispatch("a")).action, "wait");
});

test("no interruption for steering, busy threads, background work or cancelled sends", async (t) => {
  const { h, state, add, dispatch, queue } = await fixture(t);
  await add();
  assert.equal((await dispatch("old", { thread: { status: "pending" } })).action, "proceed");
  assert.equal((await dispatch("old", { attempt: "join-turn" })).action, "proceed");
  assert.equal((await dispatch("old", { thread: { status: "active" } })).action, "proceed");
  assert.equal((await dispatch("old")).action, "wait");
  state.status = "active";
  await queue("old");
  state.status = "idle";
  state.tasks = [{ taskStatus: "running" }];
  await queue("old");
  assert.match((await dispatch("old")).reason, /background/);
  state.tasks = [];
  const pending = queue("old");
  await h.emitThreadEvent("message.cancelled", { entry: makeQueueEntry({ threadId: "old" }) });
  await pending;
  assert.deepEqual(state.stops, []);
  await queue("old");
  assert.deepEqual(state.stops, ["old"]);
  assert.equal((await dispatch("old")).action, "proceed");
});

test("an unconfirmed release does not loop, and the next message retries", async (t) => {
  const { h, dispatch, add, queue } = await fixture(t);
  await add();
  h.sdk.stub("threads.stop", async () => ({ progress: "in-progress", status: "stopping" }));
  assert.equal((await dispatch("a")).action, "wait");
  const entry = await queue("a");
  assert.equal((await dispatch("a", { queuedMessages: [entry] })).action, "proceed");
  assert.equal((await dispatch("a")).action, "wait");
});
