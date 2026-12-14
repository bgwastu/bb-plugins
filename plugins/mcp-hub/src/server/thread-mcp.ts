// Codex and Claude Code read an MCP server's tool list again when it says the
// list changed, which BB's dynamic tools cannot do. This route is that server:
// one session per thread, plus a stream that announces a changed selection.
import { randomBytes } from "node:crypto";
import type { BbPluginApi, PluginAgentConfigurationContext, PluginHttpHandler } from "@get-bb/plugin-sdk";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import type { Hub } from "./hub.js";
import type { AgentCatalog } from "./selection.js";

const ROUTE = "/thread-tools";
/** Agents prefix every tool with `mcp__<name>__` and BB's chat rows show the name: short, but readable. */
const SERVER_NAME = "hub";
const HEADER = "x-mcp-hub-session";
const STORE_KEY = "thread-sessions";
const DAY = 24 * 60 * 60 * 1000;
const LIFETIME = 7 * DAY;
const KEEP_ALIVE_MS = 15_000;
/** How long a client that was just told gets to read the list on its own. */
const REREAD_MS = 3_000;
const CHANGED = 'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n';

interface ThreadLink {
  key: string;
  hostId: string;
  expires: number;
  /** The catalog revision this thread's agent last read. */
  listed?: string;
}

interface Stream {
  /** The revision this stream was last told about. */
  told?: string;
  send(text: string): void;
  close(): void;
}

export function usesThreadMcp(context: PluginAgentConfigurationContext): boolean {
  return (context.provider.id === "codex" || context.provider.id === "claude-code") && context.host !== null;
}

export async function registerThreadMcp(bb: BbPluginApi, hub: Hub, catalog: () => AgentCatalog) {
  // Saved, because a running agent keeps the headers it started with and must
  // still be let in after this plugin reloads. The key is an opaque credential
  // for one thread on one machine; it never carries an upstream URL or token.
  const saved = await bb.storage.kv.get<Record<string, ThreadLink>>(STORE_KEY);
  const links = new Map(Object.entries(saved ?? {}).filter(([, link]) => link.expires > Date.now()));
  const streams = new Map<string, Stream>();
  const toldAt = new Map<string, number>();
  const rereads = new Map<string, () => void>();
  let saving = Promise.resolve();

  function save(): void {
    // An expired entry stays in memory, where the thread's next turn revives
    // the same key; it is only left out of what is stored.
    const snapshot = Object.fromEntries([...links].filter(([, link]) => link.expires > Date.now()));
    saving = saving.then(() => bb.storage.kv.set(STORE_KEY, snapshot)).catch((error: unknown) => {
      bb.log.warn(`Could not save MCP thread sessions: ${String(error)}`);
    });
  }

  /** Slides the expiry of a session in use, saving at most about once a day. */
  function keep(link: ThreadLink): void {
    if (link.expires - Date.now() >= LIFETIME - DAY) return;
    link.expires = Date.now() + LIFETIME;
    save();
  }

  function announce(threadId: string): void {
    const stream = streams.get(threadId);
    const listed = links.get(threadId)?.listed;
    if (!stream || listed === undefined) return;
    const { revision } = catalog();
    if (listed === revision || stream.told === revision) return;
    stream.told = revision;
    toldAt.set(threadId, Date.now());
    stream.send(CHANGED);
  }

  bb.agents.experimental_contributeMcpServers((context) => {
    // Contributed even when every tool is off, so turning one on reaches a
    // thread that is already running.
    if (!usesThreadMcp(context) || !context.host || !catalog().configured) return null;
    const threadId = context.thread.id;
    const hostId = context.host.id;
    let link = links.get(threadId);
    if (!link || link.hostId !== hostId) {
      link = { key: randomBytes(32).toString("base64url"), hostId, expires: 0 };
      links.set(threadId, link);
    }
    keep(link);
    // The headers must not change between turns: a new value restarts the session.
    // Agents put `mcp__<name>__` in front of every tool, so the name is one letter.
    return [{ name: SERVER_NAME, route: ROUTE, headers: { [HEADER]: `${threadId}.${link.key}` } }];
  });

  function authorize(context: Parameters<PluginHttpHandler>[0]): { threadId: string; link: ThreadLink } | null {
    const request = context.req.raw;
    const [threadId, key] = (request.headers.get(HEADER) ?? "").split(".");
    const link = links.get(threadId);
    const caller = bb.http.experimental_caller(context);
    const hostId = caller.kind === "machine" ? caller.hostId : caller.kind === "owner" ? caller.serverHostId : null;
    if (request.headers.has("origin") || !link || link.key !== key ||
        link.expires <= Date.now() || link.hostId !== hostId) {
      return null;
    }
    keep(link);
    return { threadId, link };
  }

  bb.http.route("POST", ROUTE, async (context) => {
    const session = authorize(context);
    if (!session) return context.text("Invalid MCP Hub session.", 403);
    const { threadId, link } = session;
    const request = context.req.raw;
    const message = await request.clone().json().catch(() => null) as { method?: unknown } | null;

    // Each request gets its own server and transport, so it reads the current
    // selection, including switches, readiness and the cap.
    const server = new Server({ name: "mcp-hub", version: "1" }, { capabilities: { tools: { listChanged: true } } });
    server.setRequestHandler(ListToolsRequestSchema, () => {
      const { tools, revision } = catalog();
      if (link.listed !== revision) {
        link.listed = revision;
        save();
      }
      // It has the list again, so any later difference is news.
      const stream = streams.get(threadId);
      if (stream) stream.told = undefined;
      rereads.get(threadId)?.();
      return {
        tools: tools.map(({ name, description, inputSchema, readOnly }) => ({
          name, description, inputSchema: inputSchema as Tool["inputSchema"],
          // Codex asks before running a tool that does not say it only reads.
          ...(readOnly ? { annotations: { readOnlyHint: true } } : {}),
        })),
      };
    });
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      const tool = catalog().tools.find((entry) => entry.name === params.name);
      if (!tool) {
        return { isError: true, content: [{ type: "text", text: `"${params.name}" is no longer available in MCP Hub.` }] };
      }
      const { result } = await hub.runTool({
        threadId, serverId: tool.serverId, tool: tool.name, arguments: params.arguments ?? {},
      });
      return { content: result.content, isError: result.isError };
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      const response = await transport.handleRequest(request);
      // Codex only opens the notification stream for a server with a session id.
      if (message?.method !== "initialize") return response;
      const headers = new Headers(response.headers);
      headers.set("mcp-session-id", threadId);
      return new Response(response.body, { status: response.status, headers });
    } finally {
      await server.close();
    }
  }, { auth: "local" });

  bb.http.route("GET", ROUTE, (context) => {
    const session = authorize(context);
    if (!session) return context.text("Invalid MCP Hub session.", 403);
    const { threadId } = session;
    streams.get(threadId)?.close();
    const encoder = new TextEncoder();
    let beat: NodeJS.Timeout | undefined;
    let stream: Stream;
    function forget(): void {
      clearInterval(beat);
      if (streams.get(threadId) === stream) streams.delete(threadId);
    }
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream = {
          send: (text) => {
            try {
              controller.enqueue(encoder.encode(text));
            } catch {
              forget();
            }
          },
          close: () => {
            forget();
            try {
              controller.close();
            } catch {
              // The client had already gone.
            }
          },
        };
        streams.set(threadId, stream);
        stream.send(": connected\n\n");
        beat = setInterval(() => stream.send(": keep-alive\n\n"), KEEP_ALIVE_MS);
      },
      cancel: forget,
    });
    // Catch up on a change made while the client was not connected.
    announce(threadId);
    // no-transform stops BB's compression from holding events back.
    return new Response(body, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform" },
    });
  }, { auth: "local" });

  // Clients say goodbye on shutdown; the session stays good for a resume.
  bb.http.route("DELETE", ROUTE, (context) => context.body(null, 405), { auth: "local" });

  bb.onDispose(() => {
    for (const stream of streams.values()) stream.close();
    for (const done of rereads.values()) done();
  });

  return {
    /** Tells every connected agent whose list is out of date to read it again. */
    notify(): void {
      for (const threadId of streams.keys()) announce(threadId);
    },
    listed: (id: string) => links.get(id)?.listed,
    /** Resolves once a just-notified agent has read the list, or gives up. */
    settle(id: string): Promise<void> {
      const since = toldAt.get(id);
      const left = since === undefined ? 0 : since + REREAD_MS - Date.now();
      if (left <= 0 || !streams.has(id) || links.get(id)?.listed === catalog().revision) return Promise.resolve();
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          rereads.delete(id);
          resolve();
        };
        const timer = setTimeout(done, left);
        rereads.set(id, done);
      });
    },
    revoke(id: string): void {
      streams.get(id)?.close();
      toldAt.delete(id);
      rereads.get(id)?.();
      if (links.delete(id)) save();
    },
  };
}
