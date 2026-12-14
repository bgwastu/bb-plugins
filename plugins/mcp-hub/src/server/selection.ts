// What a session is offered, from the one set of switches there is.
//
import { createHash } from "node:crypto";
import { normaliseSchema } from "../mcp/validate.js";
import { descriptionFor, type ToolSurfaces } from "./tools.js";
import type { ServerRecord, Store, ToolRecord } from "../storage/store.js";
import type { ConnectionManager } from "../mcp/connection.js";

/** Provider sessions are capped at 256 plugin tools. */
export const TOOL_LIMIT = 256;

export interface SelectedTool {
  server: ServerRecord;
  tool: ToolRecord;
}

export interface Selection {
  /** Ordered: servers in configuration order, tools in name order. */
  tools: SelectedTool[];
  /** How many tools would have been offered before the provider cap. */
  offered: number;
  truncated: boolean;
}

export function resolveSelection(
  store: Store,
  connections: Pick<ConnectionManager, "status">,
  registered: ReadonlySet<string>,
  toolProblem: (name: string) => string | null,
): Selection {
  const servers = store.listServers().filter((server) =>
    server.enabled && connections.status(server.id).state === "ready",
  );
  const tools: SelectedTool[] = [];
  let offered = 0;

  for (const server of servers) {
    for (const tool of store.listTools(server.id)) {
      if (tool.missing || !tool.enabled) continue;
      // A name BB refused to register cannot be selected: one unknown id
      // rejects the plugin's whole selection, which would leave the thread
      // with no MCP tools at all.
      if (!registered.has(tool.name) || toolProblem(tool.name)) continue;
      offered += 1;
      if (tools.length < TOOL_LIMIT) tools.push({ server, tool });
    }
  }

  return { tools, offered, truncated: offered > TOOL_LIMIT };
}

export interface AgentCatalog {
  tools: { name: string; serverId: string; description: string; inputSchema: Record<string, unknown>; readOnly: boolean }[];
  instructions: string;
  revision: string;
  configured: boolean;
}

/** Hash only what the agent sees, never sync timestamps or connection attempts. */
export function resolveCatalog(
  store: Store,
  connections: Pick<ConnectionManager, "status">,
  surfaces: ToolSurfaces,
): AgentCatalog {
  const selection = resolveSelection(store, connections, surfaces.names(), surfaces.problem);
  const tools = selection.tools.map(({ server, tool }) => ({
    name: tool.name,
    serverId: server.id,
    description: descriptionFor(server, tool),
    inputSchema: normaliseSchema(tool.inputSchema),
    readOnly: tool.readOnly,
  }));
  const notes: string[] = [];
  if (selection.truncated) {
    notes.push(
      `${selection.offered} MCP tools are available. This session includes the first ${TOOL_LIMIT}. `
        + "Turn off unused tools in MCP settings to make room.",
    );
  }
  const servers = store.listServers();
  const broken = servers.filter((server) => server.enabled && connections.status(server.id).state === "needs-auth");
  if (broken.length) {
    notes.push(`These MCP servers need a sign-in before their tools can be offered to a session: ${broken
      .map((server) => server.name).join(", ")}.`);
  }
  const instructions = notes.join("\n\n");
  const revision = createHash("sha256").update(JSON.stringify({ tools, instructions })).digest("hex");
  return { tools, instructions, revision, configured: servers.length > 0 };
}
