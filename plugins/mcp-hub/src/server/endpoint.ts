// The external MCP surface. BB agents and other providers use the same
// catalog, switches, validation, logging and execution path.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createMcpHandler, McpServer, type Tool as McpTool } from "@modelcontextprotocol/server";
import type { Hub } from "./hub.js";
import { checkToolSchema } from "./tools.js";
import type { Store, ToolRecord } from "../storage/store.js";
import { normaliseSchema } from "../mcp/validate.js";

const ENDPOINT_PATH = "/mcp";
const PAGE_SIZE = 100;
const SERVER_VERSION = "0.4.0";

interface EndpointDeps {
  store: Store;
  hub: Hub;
  log: { warn(message: string): void };
}

function loopback(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

function requestAllowed(request: Request): boolean {
  const url = new URL(request.url);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback(url.hostname))) return false;

  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).origin === url.origin;
  } catch {
    return false;
  }
}

function readOffset(cursor: string | undefined, length: number): number {
  if (cursor === undefined) return 0;
  if (!/^(0|[1-9]\d{0,8})$/.test(cursor)) throw new Error("Invalid tools/list cursor.");
  const offset = Number(cursor);
  if (offset > length) throw new Error("The tools/list cursor has expired.");
  return offset;
}

function availableTools(store: Store): Array<{ tool: ToolRecord; serverName: string }> {
  const servers = new Map(store.listServers().filter((server) => server.enabled).map((server) => [server.id, server]));
  return store.listTools()
    .filter((tool) => tool.enabled && !tool.missing && servers.has(tool.serverId) && !checkToolSchema(tool.inputSchema))
    .map((tool) => ({ tool, serverName: servers.get(tool.serverId)!.name }))
    .sort((a, b) => a.tool.name.localeCompare(b.tool.name));
}

function toMcpTool({ tool, serverName }: ReturnType<typeof availableTools>[number]) {
  const body = tool.description.trim();
  const title = tool.title?.trim();
  const description = body || title || `${tool.upstreamName} (no description)`;
  return {
    name: tool.name,
    ...(title ? { title } : {}),
    description: `${description}\n\nFrom the MCP server "${serverName}".`,
    inputSchema: normaliseSchema(tool.inputSchema) as McpTool["inputSchema"],
  };
}

export function registerMcpEndpoint(bb: BbPluginApi, deps: EndpointDeps): void {
  const handler = createMcpHandler(
    () => {
      const server = new McpServer(
        { name: "BB MCP Hub", version: SERVER_VERSION },
        { capabilities: { tools: {} } },
      );

      server.server.setRequestHandler("tools/list", async (request) => {
        const tools = availableTools(deps.store);
        const offset = readOffset(request.params?.cursor, tools.length);
        const page = tools.slice(offset, offset + PAGE_SIZE);
        return {
          tools: page.map(toMcpTool),
          ...(offset + page.length < tools.length ? { nextCursor: String(offset + page.length) } : {}),
        };
      });

      server.server.setRequestHandler("tools/call", async (request) => {
        const { name, arguments: args } = request.params;
        const tool = deps.store.getTool(name);
        if (!tool || tool.missing) {
          return { content: [{ type: "text", text: `"${name}" is no longer available.` }], isError: true };
        }

        try {
          const outcome = await deps.hub.runTool({
            serverId: tool.serverId,
            tool: tool.name,
            arguments: args ?? {},
          });
          return { content: outcome.result.content, isError: outcome.result.isError };
        } catch (error) {
          deps.log.warn(`MCP endpoint could not call "${tool.name}" (${error instanceof Error ? error.name : "unknown error"}).`);
          return {
            content: [{ type: "text", text: `MCP Hub could not complete "${tool.name}". Check its server status in BB.` }],
            isError: true,
          };
        }
      });

      return server;
    },
    {
      legacy: "stateless",
      responseMode: "auto",
      maxRequestBodySize: 4 * 1024 * 1024,
      onerror: (error) => deps.log.warn(`MCP endpoint request failed (${error.name}).`),
    },
  );

  bb.http.route("POST", ENDPOINT_PATH, async (context) => {
    const request = context.req.raw;
    if (!requestAllowed(request)) {
      return context.text("MCP Hub requires HTTPS (except on loopback) and same-origin browser requests.", 403);
    }
    return handler.fetch(request);
  }, { auth: "token" });

  bb.onDispose(() => handler.close());
}
