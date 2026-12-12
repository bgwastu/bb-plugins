// One live MCP client per configured server, and the state each one is in.
//
// The rule this file exists to keep: a JSON-RPC error is not a dead
// connection. A server that answers `-32602 Invalid params` is working
// exactly as designed, and the old plugin dropped its client - and, for
// stdio, killed the child process other threads were still calling - every
// time a model passed a bad argument. Only a transport-level failure tears a
// connection down here; protocol errors travel back as tool results.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import {
  ErrorCode,
  McpError,
  ToolListChangedNotificationSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import type { DiscoveredTool, ServerRecord } from "../storage/store.js";
import type { SecretStore } from "../storage/secrets.js";
import { createOAuthProvider, storedRedirectUri, type HubOAuthProvider } from "./oauth.js";
import { oauthRedirectUriFor } from "../../contract.js";
import { authHeaders, createHttpTransport, describeHttpFailure } from "./http.js";
import type { StdioSupervisor } from "./stdio.js";

export type ConnectionState = "idle" | "connecting" | "ready" | "needs-auth" | "failed";

export interface ServerStatus {
  serverId: string;
  state: ConnectionState;
  protocol: "stdio" | "http" | "sse" | null;
  toolCount: number | null;
  error: string | null;
  authorizationUrl: string | null;
  lastSeenAt: number | null;
}

export interface McpConnection {
  server: ServerRecord;
  client: Client;
  transport: Transport;
  protocol: "stdio" | "http" | "sse";
}

export interface ConnectOptions {
  /** The origin the panel is on, when a browser started this. */
  origin?: string;
  signal?: AbortSignal;
}

export interface ConnectionManager {
  status(serverId: string): ServerStatus;
  statuses(): ServerStatus[];
  /** A live client, or null. */
  client(serverId: string): Client | null;
  ensure(server: ServerRecord, options?: ConnectOptions): Promise<McpConnection>;
  /** Connects, lists the tools, and returns them as the store wants them. */
  discover(server: ServerRecord, options?: ConnectOptions): Promise<{ connection: McpConnection; tools: DiscoveredTool[] }>;
  catalogReady(connection: McpConnection, toolCount: number): void;
  /** Completes a flow with the code the browser came back with. */
  finishAuth(server: ServerRecord, code: string, origin?: string): Promise<void>;
  close(serverId: string): Promise<void>;
  closeAll(): Promise<void>;
  /** Marks a server's grant dead and forgets the live client. */
  markNeedsAuth(connection: McpConnection, message: string): Promise<void>;
  markFailed(connection: McpConnection, message: string): Promise<void>;
}

export interface ConnectionDeps {
  secrets: SecretStore;
  stdio: StdioSupervisor;
  log: { warn(message: string): void; info?(message: string): void };
  /** Fired when a server says its tool list changed. */
  onToolsChanged(serverId: string): void;
  onConnectionLost?(): void;
  /**
   * A public origin for the OAuth redirect when the caller has none: the
   * desktop app and background refreshes have no web origin of their own.
   */
  fallbackOrigin?(): string | null;
  fetch?: typeof fetch;
  now?: () => number;
}

const CLIENT_INFO = { name: "bb-mcp-hub", version: "0.4.0" };
const CONNECT_TIMEOUT_MS = 15_000;
const DISCOVERY_TIMEOUT_MS = 25_000;
const MAX_TOOL_PAGES = 128;

export function describeConnectionError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/Redirect to https?:\/\/[^\s]*\/cdn-cgi\/access\/login/i.test(message)) {
    return "Cloudflare Access requires sign-in. Check the server's Service Auth policy and request headers.";
  }
  return message.replace(/https?:\/\/[^\s"'<>]+/g, (url) => {
    try { return new URL(url).origin; } catch { return "[URL]"; }
  });
}

/** A JSON-RPC error the server chose to send, as opposed to a dead pipe. */
export function isProtocolError(error: unknown): error is McpError {
  // The SDK also uses McpError for local transport closure and request timeouts.
  return error instanceof McpError
    && error.code !== ErrorCode.ConnectionClosed
    && error.code !== ErrorCode.RequestTimeout;
}

export function toolFromWire(tool: Tool): DiscoveredTool {
  return {
    name: tool.name,
    title: typeof tool.title === "string" ? tool.title : null,
    description: typeof tool.description === "string" ? tool.description : "",
    inputSchema:
      tool.inputSchema !== null && typeof tool.inputSchema === "object"
        ? (tool.inputSchema as Record<string, unknown>)
        : { type: "object" },
    readOnly: tool.annotations?.readOnlyHint === true,
  };
}

export function createConnectionManager(deps: ConnectionDeps): ConnectionManager {
  const now = deps.now ?? Date.now;
  const connections = new Map<string, McpConnection>();
  const pending = new Map<string, { controller: AbortController; attempt: Promise<McpConnection> }>();
  const statuses = new Map<string, ServerStatus>();

  function statusOf(serverId: string): ServerStatus {
    return (
      statuses.get(serverId) ?? {
        serverId,
        state: "idle",
        protocol: null,
        toolCount: null,
        error: null,
        authorizationUrl: null,
        lastSeenAt: null,
      }
    );
  }

  function setStatus(serverId: string, change: Partial<ServerStatus>): void {
    statuses.set(serverId, { ...statusOf(serverId), ...change });
  }

  /**
   * Which redirect URI a flow uses. A browser's own http(s) origin wins when
   * it starts a sign-in. Without one (desktop app, background refresh) the
   * URI the grant was made with is kept, and failing that a public origin.
   * Finishing a sign-in always reuses the URI it started with: the token
   * endpoint compares it byte for byte with the authorize request.
   */
  function redirectUriFor(server: ServerRecord, origin: string | undefined, finishing: boolean): string | null {
    const stored = storedRedirectUri(deps.secrets, server.id);
    if (finishing && stored) return stored;
    const web = origin && /^https?:\/\//.test(origin) ? origin : null;
    if (web) return oauthRedirectUriFor(web);
    if (stored) return stored;
    const fallback = deps.fallbackOrigin?.() ?? null;
    return fallback ? oauthRedirectUriFor(fallback) : null;
  }

  function oauthProviderFor(server: ServerRecord, origin?: string, finishing = false): HubOAuthProvider | undefined {
    if (server.auth !== "oauth") return undefined;
    const redirectUri = redirectUriFor(server, origin, finishing);
    if (!redirectUri) return undefined;
    const secrets = deps.secrets.get(server.id);
    const staticClient =
      server.oauthClientId !== null
        ? { clientId: server.oauthClientId, clientSecret: secrets.oauthClientSecret ?? null }
        : undefined;
    return createOAuthProvider({
      serverId: server.id,
      redirectUri,
      secrets: deps.secrets,
      staticClient,
      scopes: server.oauthScopes,
    });
  }

  async function open(
    server: ServerRecord,
    protocol: "stdio" | "http" | "sse",
    signal: AbortSignal,
    authProvider?: OAuthClientProvider,
  ): Promise<McpConnection> {
    const secrets = deps.secrets.get(server.id);
    const transport =
      protocol === "stdio"
        ? await deps.stdio.transportFor(server, secrets.env ?? {})
        : createHttpTransport({
            server,
            protocol,
            headers: authHeaders(server, secrets),
            authProvider,
            fetch: deps.fetch,
          });

    const client = new Client(CLIENT_INFO, { capabilities: {} });
    let closed = false;

    const connection: McpConnection = { server, client, transport, protocol };
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      if (connections.get(server.id) === connection) deps.onToolsChanged(server.id);
    });

    transport.onclose = () => {
      if (closed) return;
      closed = true;
      const live = connections.get(server.id);
      if (live !== connection) return;
      connections.delete(server.id);
      setStatus(server.id, {
        state: "failed",
        error: `${server.name} closed the connection`,
      });
      deps.onConnectionLost?.();
    };

    let closing: Promise<void> | undefined;
    function closeTransport(): Promise<void> {
      return closing ??= transport.close().catch(() => undefined);
    }
    const abort = () => { void closeTransport(); };
    signal.addEventListener("abort", abort, { once: true });
    try {
      signal.throwIfAborted();
      await client.connect(transport, { signal });
      signal.throwIfAborted();
      if (closed) throw new Error(`${server.name} closed the connection`);
    } catch (error) {
      closed = true;
      await closeTransport();
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }

    connections.set(server.id, connection);
    setStatus(server.id, {
      protocol,
      authorizationUrl: null,
      toolCount: null,
    });
    return connection;
  }

  async function connect(server: ServerRecord, signal: AbortSignal, options: ConnectOptions): Promise<McpConnection> {
    setStatus(server.id, { state: "connecting", error: null });
    const provider = oauthProviderFor(server, options.origin);

    if (server.transport === "stdio") {
      return open(server, "stdio", AbortSignal.any([signal, AbortSignal.timeout(CONNECT_TIMEOUT_MS)]));
    }

    try {
      return await open(server, "http", AbortSignal.any([signal, AbortSignal.timeout(CONNECT_TIMEOUT_MS)]), provider);
    } catch (error) {
      signal.throwIfAborted();
      const failure = describeHttpFailure(error);
      const display = describeConnectionError(failure);
      if (display.startsWith("Cloudflare Access")) throw new Error(display);
      if (error instanceof UnauthorizedError || (error instanceof StreamableHTTPError && [401, 403].includes(error.code ?? 0))) {
        throw Object.assign(new Error("Sign in required"), {
          name: "NeedsAuthorizationError",
          authorizationUrl: provider?.authorizationUrl ?? null,
        });
      }
      // A streamable probe that fails on the transport may be a server that
      // only speaks SSE. One fallback, then report the streamable error,
      // which is the one about the protocol the user's server claims.
      try {
        return await open(server, "sse", AbortSignal.any([signal, AbortSignal.timeout(CONNECT_TIMEOUT_MS)]), provider);
      } catch (fallbackError) {
        signal.throwIfAborted();
        if (fallbackError instanceof UnauthorizedError) {
          throw Object.assign(new Error("Sign in required"), {
            name: "NeedsAuthorizationError",
            authorizationUrl: provider?.authorizationUrl ?? null,
          });
        }
        throw Object.assign(new Error(display), {
          name: "ConnectionFailedError",
          stderr: deps.stdio.stderrTail(server.id),
        });
      }
    }
  }

  function ensure(server: ServerRecord, options: ConnectOptions = {}): Promise<McpConnection> {
    const existing = connections.get(server.id);
    if (existing) return Promise.resolve(existing);
    const inFlight = pending.get(server.id);
    if (inFlight) return inFlight.attempt;

    const controller = new AbortController();
    const attempt = connect(server, controller.signal, options)
      .catch((error: unknown) => {
        if (controller.signal.aborted) throw error;
        const name = (error as { name?: string }).name;
        if (name === "NeedsAuthorizationError") {
          setStatus(server.id, {
            state: "needs-auth",
            error: "Sign in required",
            authorizationUrl: (error as { authorizationUrl?: string | null }).authorizationUrl ?? null,
          });
        } else {
          setStatus(server.id, { state: "failed", error: describeConnectionError(error) });
        }
        if (name === "NeedsAuthorizationError") throw error;
        throw new Error(describeConnectionError(error), { cause: error });
      })
      .finally(() => {
        if (pending.get(server.id)?.controller === controller) pending.delete(server.id);
      });
    pending.set(server.id, { controller, attempt });
    return attempt;
  }

  async function discover(server: ServerRecord, options: ConnectOptions = {}) {
    options.signal?.throwIfAborted();
    let connection = await ensure(server, options);
    const deadline = AbortSignal.timeout(DISCOVERY_TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
    for (let attempt = 0; ; attempt += 1) {
      try {
        const tools: DiscoveredTool[] = [];
        const cursors = new Set<string>();
        let cursor: string | undefined;
        do {
          const page = await connection.client.listTools(cursor === undefined ? undefined : { cursor }, { signal });
          for (const tool of page.tools) tools.push(toolFromWire(tool));
          cursor = page.nextCursor;
          if (cursor !== undefined) {
            if (cursors.size + 1 >= MAX_TOOL_PAGES || cursors.has(cursor)) {
              throw new Error("The MCP server returned an incomplete or looping tool list.");
            }
            cursors.add(cursor);
          }
        } while (cursor !== undefined);
        if (connections.get(server.id) !== connection) throw new Error("The MCP connection changed during discovery.");
        return { connection, tools };
      } catch (error) {
        options.signal?.throwIfAborted();
        if (connections.get(server.id) !== connection) throw new Error(describeConnectionError(error));
        const expired = error instanceof StreamableHTTPError && error.code === 404
          && connection.transport instanceof StreamableHTTPClientTransport && Boolean(connection.transport.sessionId);
        if (expired && attempt === 0 && !signal.aborted) {
          await close(server.id);
          options.signal?.throwIfAborted();
          connection = await ensure(server, options);
          continue;
        }
        const message = describeConnectionError(error);
        if (error instanceof UnauthorizedError || (error instanceof StreamableHTTPError && [401, 403].includes(error.code ?? 0))) {
          await markNeedsAuth(connection, message);
        } else {
          await markFailed(connection, message);
        }
        throw new Error(message);
      }
    }
  }

  function catalogReady(connection: McpConnection, toolCount: number): void {
    const { id } = connection.server;
    if (connections.get(id) === connection) {
      setStatus(id, { toolCount, lastSeenAt: now(), state: "ready", error: null });
    }
  }

  async function finishAuth(server: ServerRecord, code: string, origin?: string): Promise<void> {
    const provider = oauthProviderFor(server, origin, true);
    if (!provider) throw new Error(`"${server.name}" is not configured for OAuth.`);
    if (!server.url) throw new Error(`"${server.name}" has no URL.`);
    const { auth } = await import("@modelcontextprotocol/sdk/client/auth.js");
    const result = await auth(provider, {
      serverUrl: server.url,
      authorizationCode: code,
      fetchFn: deps.fetch ? (input, init) => deps.fetch!(input, init) : undefined,
    });
    if (result !== "AUTHORIZED") {
      throw new Error("The authorization server did not accept this sign-in.");
    }
    await close(server.id);
    setStatus(server.id, { state: "idle", error: null, authorizationUrl: null });
  }

  async function close(serverId: string): Promise<void> {
    const inFlight = pending.get(serverId);
    pending.delete(serverId);
    inFlight?.controller.abort();
    const connection = connections.get(serverId);
    connections.delete(serverId);
    setStatus(serverId, { state: "idle", protocol: null, error: null, authorizationUrl: null });
    if (!connection) return;
    try {
      await connection.transport.close();
    } catch {
      // The transport is being thrown away either way.
    }
  }

  async function closeAll(): Promise<void> {
    await Promise.all([...new Set([...connections.keys(), ...pending.keys()])].map((serverId) => close(serverId)));
  }

  async function retire(connection: McpConnection, state: "needs-auth" | "failed", error: string): Promise<void> {
    const { id } = connection.server;
    // Another call or a settings change may already have replaced this client.
    if (connections.get(id) !== connection) return;
    connections.delete(id);
    setStatus(id, { state, error, toolCount: null });
    deps.onConnectionLost?.();
    await connection.transport.close().catch(() => undefined);
  }

  function markNeedsAuth(connection: McpConnection, message: string): Promise<void> {
    return retire(connection, "needs-auth", message);
  }

  function markFailed(connection: McpConnection, message: string): Promise<void> {
    return retire(connection, "failed", message);
  }

  return {
    status: statusOf,
    statuses: () => [...statuses.values()],
    client: (serverId) => connections.get(serverId)?.client ?? null,
    ensure,
    discover,
    catalogReady,
    finishAuth,
    close,
    closeAll,
    markNeedsAuth,
    markFailed,
  };
}
