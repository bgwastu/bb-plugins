import type { ServerView, ToolProblem, ToolView } from "../../contract.js";

const TOOL_LIMIT = 256;

export interface ToolContextEstimate {
  /** Estimated tokens for tool definitions currently passed to BB agents. */
  totalTokens: number;
  /** Tools that pass current switches/readiness checks before the provider cap. */
  offered: number;
  /** Tools included after the provider's 256-tool cap. */
  included: number;
  byServer: ReadonlyMap<string, number>;
  includedNames: ReadonlySet<string>;
}

function toolDescription(server: ServerView, tool: ToolView): string {
  const body = tool.description.trim();
  const title = tool.title?.trim();
  const heading = body || title || `${tool.upstreamName} (no description)`;
  return `${heading}\n\nFrom the MCP server "${server.name}".`;
}

/**
 * Estimate the size of the same name, description and schema BB registers.
 * This uses four UTF-8 bytes per token as a provider-neutral heuristic; it is
 * not a tokenizer and will differ from actual provider usage.
 */
export function estimateToolDefinitionTokens(server: ServerView, tool: ToolView): number {
  const inputSchema = tool.inputSchema.type === undefined
    ? { ...tool.inputSchema, type: "object" }
    : tool.inputSchema;
  const serialized = JSON.stringify({
    name: tool.name,
    description: toolDescription(server, tool),
    inputSchema,
  });
  return Math.max(1, Math.ceil(new TextEncoder().encode(serialized).length / 4));
}

/** Estimate tools that would actually be projected, in the same order/cap. */
export function estimateToolContext(
  servers: ServerView[],
  tools: ToolView[],
  problems: ToolProblem[],
): ToolContextEstimate {
  const problemNames = new Set(problems.map((problem) => problem.name));
  const byServer = new Map<string, number>();
  const includedNames = new Set<string>();
  let offered = 0;
  let included = 0;
  let totalTokens = 0;

  for (const server of servers) {
    if (!server.enabled || server.state !== "ready") continue;

    // Store ordering is SQLite's binary ordering by upstream_name.
    const serverTools = tools
      .filter((tool) => tool.serverId === server.id)
      .sort((left, right) => left.upstreamName < right.upstreamName ? -1 : left.upstreamName > right.upstreamName ? 1 : 0);

    for (const tool of serverTools) {
      if (tool.missing || !tool.enabled || tool.problem || problemNames.has(tool.name)) continue;
      offered += 1;
      if (included >= TOOL_LIMIT) continue;

      const tokens = estimateToolDefinitionTokens(server, tool);
      totalTokens += tokens;
      included += 1;
      includedNames.add(tool.name);
      byServer.set(server.id, (byServer.get(server.id) ?? 0) + tokens);
    }
  }

  return { totalTokens, offered, included, byServer, includedNames };
}

export function formatEstimatedTokens(tokens: number): string {
  return new Intl.NumberFormat().format(tokens);
}
