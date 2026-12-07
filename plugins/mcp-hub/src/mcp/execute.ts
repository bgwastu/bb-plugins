// One tool call: validate, connect, send, translate, record.
//
// Every failure mode gets its own answer instead of one generic error. A bad
// argument names the field; a JSON-RPC error quotes the server's code and
// message; a dead grant says to reconnect; a dead pipe is retried once for a
// read-only tool and never for a write, because a write that may have landed
// must not land twice.
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ServerRecord, ToolRecord } from "../storage/store.js";
import { translateResult, type TranslatedResult } from "./content.js";
import { describeConnectionError, isProtocolError, type ConnectionManager, type McpConnection } from "./connection.js";
import { checkArguments } from "./validate.js";

export interface ExecuteOutcome {
  result: TranslatedResult;
  durationMs: number;
  /** Set when the call did not reach the server or the server refused it. */
  failure: string | null;
}

export interface ExecuteDeps {
  connections: ConnectionManager;
  getServer(): ServerRecord | null;
  now?: () => number;
}

function isUnauthorized(error: unknown): boolean {
  if (error instanceof UnauthorizedError) return true;
  if (error instanceof Error && error.name === "NeedsAuthorizationError") return true;
  if (error instanceof StreamableHTTPError) return error.code === 401 || error.code === 403;
  return false;
}

function failed(message: string, durationMs: number): ExecuteOutcome {
  return {
    result: { content: [{ type: "text", text: message }], isError: true },
    durationMs,
    failure: message,
  };
}

/**
 * Calls one tool on one server.
 *
 * `arguments` is whatever the model sent. It is checked against the schema the
 * server advertised at its last sync, which is the schema the model was shown.
 */
export async function executeTool(
  deps: ExecuteDeps,
  request: {
    server: ServerRecord;
    tool: ToolRecord;
    arguments: unknown;
  },
): Promise<ExecuteOutcome> {
  const now = deps.now ?? Date.now;
  const started = now();
  const { server, tool } = request;

  if (!server.enabled) {
    return failed(
      `The MCP server "${server.name}" is turned off in the MCP settings, so "${tool.upstreamName}" was not called.`,
      0,
    );
  }

  const checked = checkArguments(tool.inputSchema, request.arguments);
  if (!checked.ok) {
    return failed(`${checked.message}. The tool was not called.`, now() - started);
  }

  for (let attempt = 0; ; attempt += 1) {
    // A read can be retried after the server was switched off or edited.
    const current = deps.getServer();
    if (!current?.enabled) {
      return failed(`The MCP server "${server.name}" is no longer enabled.`, now() - started);
    }
    let connection: McpConnection | undefined;
    try {
      connection = await deps.connections.ensure(current);
      const raw = await connection.client.callTool({
        name: tool.upstreamName,
        arguments: checked.arguments,
      });
      return {
        result: translateResult(raw as CallToolResult),
        durationMs: now() - started,
        failure: null,
      };
    } catch (error) {
      const detail = describeConnectionError(error);
      if (isProtocolError(error)) {
        return failed(`The server refused the call: ${detail} (code ${error.code}).`, now() - started);
      }
      if (isUnauthorized(error)) {
        if (connection) await deps.connections.markNeedsAuth(connection, detail);
        return failed(
          `"${server.name}" needs you to sign in again. Open the MCP settings and press Connect.`,
          now() - started,
        );
      }

      // Retire only the client that failed. Another call may have reconnected.
      if (connection) await deps.connections.markFailed(connection, detail);
      if (tool.readOnly && attempt === 0) continue;
      const uncertain = connection && !tool.readOnly
        ? " The call may have reached the server and was not retried."
        : "";
      return failed(`The connection to "${server.name}" failed: ${detail}.${uncertain}`, now() - started);
    }
  }
}
