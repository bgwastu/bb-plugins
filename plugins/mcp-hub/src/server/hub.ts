// The domain layer: everything a server, a selection or a catalog *is*.
//
// No transport, no RPC, no UI. server.ts builds it, rpc.ts and cli.ts call it,
// and the background service drives it. That keeps the three surfaces from
// each growing their own version of "add a server".
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { slugify, uniqueId } from "../mcp/naming.js";
import type { ServerSecrets } from "../storage/secrets.js";
import type { SecretStore } from "../storage/secrets.js";
import type { ServerRecord, Store, ToolRecord } from "../storage/store.js";
import type { ConnectionManager } from "../mcp/connection.js";
import type { ExecuteOutcome } from "../mcp/execute.js";
import { executeTool } from "../mcp/execute.js";
import type { Credentials, ServerInput, ServerView, Snapshot, ToolView } from "../../contract.js";
import { oauthRedirectUriFor } from "../../contract.js";
import { resolveSelection } from "./selection.js";
import { describeGrant, forgetTokens, hasTokens, storedRedirectUri } from "../mcp/oauth.js";
import { checkToolSchema } from "./tools.js";

export interface Restarter {
  apply(threadId: string, interrupt: boolean): Promise<{ restarted: boolean; deferred: boolean }>;
}

export function createRestarter(bb: BbPluginApi): Restarter {
  const waiting = new Set<string>();
  const applying = new Map<string, ReturnType<Restarter["apply"]>>();

  function apply(threadId: string, interrupt: boolean): ReturnType<Restarter["apply"]> {
    const current = applying.get(threadId);
    if (current) {
      return interrupt
        ? current.then((result) => result.deferred ? apply(threadId, true) : result)
        : current;
    }
    // Arm before reading status so a turn that finishes during the read can
    // trigger a recheck even if the returned status still says it is busy.
    if (!interrupt) waiting.add(threadId);
    const result = Promise.resolve().then(async () => {
      try {
        if (!interrupt) {
          const { status } = await bb.sdk.threads.get({ threadId });
          if (status !== "idle" && status !== "error") {
            return { restarted: false, deferred: true };
          }
        }
        waiting.delete(threadId);
        const stopped = await bb.sdk.threads.stop({ threadId });
        return { restarted: stopped.progress === "complete", deferred: false };
      } catch {
        waiting.delete(threadId);
        return { restarted: false, deferred: false };
      }
    }).finally(() => applying.delete(threadId));
    applying.set(threadId, result);
    return result;
  }

  function settled({ thread }: { thread: { id: string } }): void {
    const threadId = thread.id;
    if (!waiting.has(threadId)) return;
    void Promise.resolve(applying.get(threadId)).then(async () => {
      if (!waiting.has(threadId)) return;
      const result = await apply(threadId, false);
      if (!result.restarted && !result.deferred) {
        bb.log.warn(`Could not apply the MCP tool changes to thread "${threadId}".`);
      }
    });
  }

  bb.events.on("thread.idle", settled);
  bb.events.on("thread.failed", settled);
  bb.events.on("thread.deleted", ({ thread }) => { waiting.delete(thread.id); });
  bb.events.on("thread.archived", ({ thread }) => { waiting.delete(thread.id); });
  return { apply };
}

export interface HubDeps {
  store: Store;
  secrets: SecretStore;
  connections: ConnectionManager;
  restarter: Restarter;
  /** Every name this plugin registered with BB, for selection filtering. */
  registered(): ReadonlySet<string>;
  /** Registers cached tools that are not registered yet; returns new names. */
  registerTools(): string[];
  /** A tool BB refused to register, by name. */
  toolProblem(name: string): string | null;
  /** Called after anything a client should see change. */
  publish(): void;
  log: { warn(message: string): void };
}

export interface Hub {
  snapshot(origin?: string): Snapshot;
  createServer(input: ServerInput, origin?: string): Promise<{ id: string; authorizationUrl: string | null; error: string | null }>;
  updateServer(input: ServerInput, origin?: string): Promise<{ id: string; authorizationUrl: string | null; error: string | null }>;
  removeServer(id: string): Promise<void>;
  setServerEnabled(id: string, enabled: boolean, waitForRefresh?: boolean): Promise<void>;
  sync(server: ServerRecord, origin?: string, fromNotification?: boolean): Promise<SyncResult>;
  syncById(id: string, origin?: string): Promise<SyncResult>;
  syncAll(origin?: string): Promise<{ servers: number; tools: number; failed: number }>;
  connect(id: string, origin?: string): Promise<{ state: ServerView["state"]; authorizationUrl: string | null; tools: number; error: string | null }>;
  disconnect(id: string): Promise<void>;
  completeOAuth(id: string, code: string, origin?: string): Promise<{ tools: number; error: string | null }>;
  /** The server a callback's `state` belongs to, or null. */
  resolveOAuthState(state: string): string | null;
  /** What is stored for one server, values included, for the Credentials tab. */
  credentials(id: string): Credentials;
  /** Forgets the OAuth grant and disconnects; the next connect asks to sign in. */
  signOut(id: string): Promise<void>;
  /** Replaces the bearer token (`""` removes it) and reconnects. */
  setBearer(id: string, bearer: string, origin?: string): Promise<{ tools: number; error: string | null }>;
  setToolEnabled(names: string[], enabled: boolean): number;
  runTool(request: { serverId: string; tool: string; arguments: unknown; threadId?: string }): Promise<ExecuteOutcome>;
  calls(serverId: string, limit: number): ReturnType<Store["listCalls"]>;
  /** Stops a thread so its next message builds a session from the current switches. */
  restartThread(threadId: string, interrupt: boolean): Promise<{ restarted: boolean; deferred: boolean }>;
  dispose(): void;
}

interface SyncResult { tools: number; added: string[]; changed: boolean }
interface QueuedRefresh { promise: Promise<SyncResult>; reconnect: boolean; origin?: string }

function cleanArgs(args: string[] | undefined): string[] {
  return (args ?? []).map((arg) => arg.trim()).filter((arg) => arg.length > 0);
}

export function createHub(bb: BbPluginApi, deps: HubDeps): Hub {
  const { store, secrets, connections, restarter } = deps;
  const refreshes = new Map<string, {
    controller: AbortController;
    current: Promise<SyncResult>;
    followUp?: QueuedRefresh;
  }>();
  let disposed = false;

  function invalidate(id: string): void {
    refreshes.get(id)?.controller.abort(new Error("Server configuration changed during refresh."));
    refreshes.delete(id);
  }

  function secretFlags(id: string): {
    hasBearer: boolean;
    hasHeaders: boolean;
    hasEnv: boolean;
    hasOAuthClientSecret: boolean;
    hasOAuthTokens: boolean;
  } {
    const stored = secrets.get(id);
    return {
      hasBearer: Boolean(stored.bearer),
      hasHeaders: Object.keys(stored.headers ?? {}).length > 0,
      hasEnv: Object.keys(stored.env ?? {}).length > 0,
      hasOAuthClientSecret: Boolean(stored.oauthClientSecret),
      hasOAuthTokens: hasTokens(secrets, id),
    };
  }

  function serverView(server: ServerRecord, origin?: string): ServerView {
    const status = connections.status(server.id);
    const flags = secretFlags(server.id);
    return {
      id: server.id,
      name: server.name,
      transport: server.transport,
      url: server.url,
      command: server.command,
      args: server.args,
      cwd: server.cwd,
      auth: server.auth,
      oauthClientId: server.oauthClientId,
      oauthScopes: server.oauthScopes,
      enabled: server.enabled,
      createdAt: server.createdAt,
      lastSeenAt: server.lastSeenAt,
      ...flags,
      redirectUri: origin ? oauthRedirectUriFor(origin) : null,
      registeredRedirectUri: storedRedirectUri(secrets, server.id),
      state: status.state,
      refreshing: refreshes.has(server.id),
      protocol: status.protocol,
      toolCount: store.listTools(server.id).filter((tool) => !tool.missing).length,
      error: status.error,
      authorizationUrl: status.authorizationUrl,
    };
  }

  function toolView(tool: ToolRecord): ToolView {
    return {
      serverId: tool.serverId,
      name: tool.name,
      upstreamName: tool.upstreamName,
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      readOnly: tool.readOnly,
      enabled: tool.enabled,
      missing: tool.missing,
      problem: deps.toolProblem(tool.name),
    };
  }

  function snapshot(origin?: string): Snapshot {
    const selection = resolveSelection(store, connections, deps.registered(), deps.toolProblem);
    return {
      servers: store.listServers().map((server) => serverView(server, origin)),
      tools: store.listTools().map(toolView),
      problems: store
        .listTools()
        .map((tool) => ({ name: tool.name, reason: deps.toolProblem(tool.name) }))
        .filter((problem): problem is { name: string; reason: string } => problem.reason !== null),
      offered: selection.offered,
      truncated: selection.truncated,
    };
  }

  function validateInput(input: ServerInput): void {
    if (input.transport === "stdio") {
      if (!input.command?.trim()) throw new Error("A local command needs a command to run.");
      if (input.url?.trim()) throw new Error("A local command has no URL.");
    } else {
      if (!input.url?.trim()) throw new Error("A remote server needs a URL.");
      let parsed: URL;
      try {
        parsed = new URL(input.url.trim());
      } catch {
        throw new Error (`"${input.url}" is not a URL.`);
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("A remote MCP server URL must be http or https.");
      }
      if (!input.auth) throw new Error("Choose how this server authenticates.");
    }
  }

  /** Writes only the credential fields the form actually supplied. */
  function writeSecrets(id: string, input: ServerInput): void {
    secrets.update(id, (current) => {
      const next: ServerSecrets = { ...current };
      if (input.bearer !== undefined) {
        if (input.bearer === "") delete next.bearer;
        else next.bearer = input.bearer;
      }
      if (input.headers !== undefined) {
        next.headers = Object.fromEntries(
          Object.entries(input.headers).filter(([, value]) => value.trim().length > 0),
        );
      }
      if (input.env !== undefined) {
        next.env = Object.fromEntries(
          Object.entries(input.env).filter(([, value]) => value.trim().length > 0),
        );
      }
      if (input.oauthClientSecret !== undefined) {
        if (input.oauthClientSecret === "") delete next.oauthClientSecret;
        else next.oauthClientSecret = input.oauthClientSecret;
      }
      return next;
    });
  }

  function refresh(id: string, origin?: string, followUp = false, reconnect = false): Promise<SyncResult> {
    if (disposed) return Promise.reject(new Error("MCP Hub is stopping."));

    async function read(signal: AbortSignal, replace: boolean): Promise<SyncResult> {
      signal.throwIfAborted();
      const server = store.getServer(id);
      if (!server?.enabled) throw new Error("Turn on this MCP server before refreshing it.");
      if (replace) await connections.close(id);
      signal.throwIfAborted();
      const { connection, tools } = await connections.discover(server, { origin, signal });
      signal.throwIfAborted();
      if (connections.client(id) !== connection.client) throw new Error("The MCP connection changed during discovery.");
      const changed = store.syncTools(id, tools, Date.now());
      const added = deps.registerTools();
      connections.catalogReady(connection, tools.length);
      return { tools: tools.length, added, changed };
    }

    const active = refreshes.get(id);
    if (active) {
      if (!followUp && !reconnect) return active.followUp?.promise ?? active.current;
      if (active.followUp) {
        if (reconnect) active.followUp.reconnect = true;
        if (origin) active.followUp.origin = origin;
        return active.followUp.promise;
      }
      const queued: QueuedRefresh = {
        origin,
        reconnect,
        promise: active.current.catch(() => undefined).then(() => {
          active.controller.signal.throwIfAborted();
          if (refreshes.get(id) === active) refreshes.delete(id);
          return refresh(id, queued.origin, false, queued.reconnect);
        }),
      };
      active.followUp = queued;
      return queued.promise;
    }

    const controller = new AbortController();
    const current = Promise.resolve().then(() => read(controller.signal, reconnect)).finally(() => {
      const entry = refreshes.get(id);
      if (entry?.controller !== controller) return;
      if (!entry.followUp) refreshes.delete(id);
      deps.publish();
    });
    refreshes.set(id, { controller, current });
    deps.publish();
    return current;
  }

  function sync(server: ServerRecord, origin?: string, fromNotification?: boolean) {
    return refresh(server.id, origin, fromNotification);
  }

  async function connect(server: ServerRecord, origin?: string, reconnect = false) {
    try {
      const result = await refresh(server.id, origin, false, reconnect);
      return { state: "ready" as const, authorizationUrl: null, tools: result.tools, error: null };
    } catch (error) {
      const status = connections.status(server.id);
      deps.publish();
      return {
        state: status.state,
        authorizationUrl: status.authorizationUrl,
        tools: 0,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  return {
    snapshot,

    async createServer(input, origin) {
      validateInput(input);
      const taken = new Set(store.listServers().map((server) => server.id));
      const id = uniqueId(slugify(input.name), taken);
      const record: ServerRecord = {
        id,
        name: input.name.trim(),
        transport: input.transport,
        url: input.transport === "http" ? (input.url?.trim() ?? null) : null,
        command: input.transport === "stdio" ? (input.command ?? "").trim() : null,
        args: cleanArgs(input.args),
        cwd: input.cwd?.trim() ? input.cwd.trim() : null,
        auth: input.transport === "http" ? input.auth : "none",
        oauthClientId: input.oauthClientId?.trim() ? input.oauthClientId.trim() : null,
        oauthScopes: input.oauthScopes?.trim() ? input.oauthScopes.trim() : null,
        enabled: input.enabled,
        createdAt: Date.now(),
        lastSeenAt: null,
      };
      store.saveServer(record);
      writeSecrets(id, input);
      deps.publish();
      if (!input.connect || !record.enabled) {
        return { id, authorizationUrl: null, error: null };
      }
      const result = await connect(record, origin);
      return { id, authorizationUrl: result.authorizationUrl, error: result.error };
    },

    async updateServer(input, origin) {
      if (!input.id) throw new Error("No server to update.");
      const existing = store.getServer(input.id);
      if (!existing) throw new Error("That server no longer exists.");
      validateInput(input);
      const record: ServerRecord = {
        ...existing,
        name: input.name.trim(),
        transport: input.transport,
        url: input.transport === "http" ? (input.url?.trim() ?? null) : null,
        command: input.transport === "stdio" ? (input.command ?? "").trim() : null,
        args: cleanArgs(input.args),
        cwd: input.cwd?.trim() ? input.cwd.trim() : null,
        auth: input.transport === "http" ? input.auth : "none",
        oauthClientId: input.oauthClientId?.trim() ? input.oauthClientId.trim() : null,
        oauthScopes: input.oauthScopes?.trim() ? input.oauthScopes.trim() : null,
        enabled: input.enabled,
      };
      invalidate(record.id);
      store.saveServer(record);
      writeSecrets(record.id, input);
      // Headers, a token, a command or a URL all live in the transport this
      // closed connection was built with, so it cannot be reused.
      await connections.close(record.id);
      deps.publish();
      if (!input.connect || !record.enabled) {
        return { id: record.id, authorizationUrl: null, error: null };
      }
      const result = await connect(record, origin);
      return { id: record.id, authorizationUrl: result.authorizationUrl, error: result.error };
    },

    async removeServer(id) {
      invalidate(id);
      secrets.remove(id);
      store.removeServer(id);
      await connections.close(id);
      deps.publish();
    },

    async setServerEnabled(id, enabled, waitForRefresh) {
      const server = store.getServer(id);
      if (!server) throw new Error("That server no longer exists.");
      if (server.enabled === enabled) return;
      store.setServerEnabled(id, enabled);
      if (!enabled) {
        invalidate(id);
        await connections.close(id);
      }
      deps.publish();
      if (enabled) {
        const refreshed = refresh(id).catch((error: unknown) => {
          deps.log.warn(`Could not refresh "${server.name}": ${String(error)}`);
        });
        if (waitForRefresh) await refreshed;
      }
    },

    sync,

    async syncById(id, origin) {
      const server = store.getServer(id);
      if (!server) throw new Error("That server no longer exists.");
      return sync(server, origin);
    },

    async syncAll(origin) {
      let servers = 0;
      let tools = 0;
      let failed = 0;
      const enabled = store.listServers().filter((server) => server.enabled);
      for (let offset = 0; offset < enabled.length; offset += 4) {
        const batch = enabled.slice(offset, offset + 4);
        for (const result of await Promise.all(batch.map(async (server) => {
          try {
            return await sync(server, origin);
          } catch (error) {
            deps.log.warn(`Could not read tools from "${server.name}": ${String(error)}`);
            return null;
          }
        }))) {
          if (result) {
            servers += 1;
            tools += result.tools;
          } else {
            failed += 1;
          }
        }
      }
      return { servers, tools, failed };
    },

    async connect(id, origin) {
      const server = store.getServer(id);
      if (!server) throw new Error("That server no longer exists.");
      const result = await connect(server, origin, true);
      return result;
    },

    async disconnect(id) {
      invalidate(id);
      await connections.close(id);
      deps.publish();
    },

    resolveOAuthState(state) {
      return secrets.findByOAuthState(state);
    },

    async completeOAuth(id, code, origin) {
      const server = store.getServer(id);
      if (!server) throw new Error("That server no longer exists.");
      try {
        invalidate(id);
        await connections.finishAuth(server, code, origin);
        const result = await refresh(id, origin);
        return { tools: result.tools, error: null };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        deps.publish();
        return { tools: 0, error: message };
      }
    },

    credentials(id) {
      const server = store.getServer(id);
      if (!server) throw new Error("That server no longer exists.");
      const stored = secrets.get(id);
      return {
        bearer: stored.bearer ?? null,
        headers: stored.headers ?? {},
        env: stored.env ?? {},
        oauth: server.auth === "oauth" ? describeGrant(secrets, id, server.oauthClientId) : null,
      };
    },

    async signOut(id) {
      const server = store.getServer(id);
      if (!server) throw new Error("That server no longer exists.");
      invalidate(id);
      forgetTokens(secrets, id);
      await connections.close(id);
      deps.publish();
      // Connecting without a grant is what moves the server to "Sign-in
      // needed", so the panel offers Sign in instead of a stale Connected.
      if (server.enabled && server.auth === "oauth") {
        void refresh(id).catch(() => undefined);
      }
    },

    async setBearer(id, bearer, origin) {
      const server = store.getServer(id);
      if (!server) throw new Error("That server no longer exists.");
      if (server.auth !== "bearer") throw new Error(`"${server.name}" does not use a bearer token.`);
      const token = bearer.trim();
      invalidate(id);
      secrets.update(id, (current) => {
        const next: ServerSecrets = { ...current };
        if (token === "") delete next.bearer;
        else next.bearer = token;
        return next;
      });
      // The old token lives in the open transport's headers.
      await connections.close(id);
      deps.publish();
      if (!server.enabled) return { tools: 0, error: null };
      const result = await connect(server, origin, true);
      return { tools: result.tools, error: result.error };
    },

    setToolEnabled(names, enabled) {
      const updated = store.setToolsEnabled(names, enabled);
      deps.publish();
      return updated;
    },

    async runTool(request) {
      const server = store.getServer(request.serverId);
      if (!server) throw new Error("That server no longer exists.");
      const tool = store
        .listTools(server.id)
        .find((candidate) => candidate.name === request.tool || candidate.upstreamName === request.tool);
      if (!tool) throw new Error(`"${request.tool}" is not a tool on "${server.name}".`);
      if (tool.missing) throw new Error(`"${request.tool}" is no longer available on "${server.name}".`);
      if (!tool.enabled) throw new Error(`"${request.tool}" is turned off in the MCP settings.`);
      const schemaProblem = checkToolSchema(tool.inputSchema);
      if (schemaProblem) throw new Error(`"${request.tool}" is unavailable: ${schemaProblem}.`);
      const previousStatus = connections.status(server.id).state;
      const outcome = await executeTool(
        { connections, getServer: () => store.getServer(server.id) },
        { server, tool, arguments: request.arguments },
      );
      store.recordCall({
        at: Date.now(),
        serverId: server.id,
        tool: tool.upstreamName,
        threadId: request.threadId ?? null,
        ok: outcome.failure === null && !outcome.result.isError,
        durationMs: outcome.durationMs,
        error: outcome.failure,
      });
      const status = connections.status(server.id).state;
      if (status !== previousStatus) deps.publish();
      if (status === "connecting" && connections.client(server.id)) {
        // An existing session can reconnect through a call. Verify its catalog
        // before offering tools from the replacement client to another session.
        void refresh(server.id).catch((error: unknown) => {
          deps.log.warn(`Could not refresh "${server.name}" after a call: ${String(error)}`);
        });
      }
      return outcome;
    },

    calls(serverId, limit) {
      return store.listCalls(serverId, limit);
    },

    async restartThread(threadId, interrupt) {
      // A switch that was just turned on is still listing its tools; stopping now would build the next session without them.
      await Promise.allSettled([...refreshes.values()].map((entry) => entry.current));
      return restarter.apply(threadId, interrupt);
    },
    dispose() {
      disposed = true;
      for (const id of refreshes.keys()) invalidate(id);
    },
  };
}
