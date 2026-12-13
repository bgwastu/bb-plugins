// The panel's only way in. One handler per contract method, no logic: what a
// server is belongs to hub.ts, and this file exists so the RPC surface cannot
// grow its own copy of it.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { contract } from "../../contract.js";
import type { Hub } from "./hub.js";

export function registerRpc(bb: BbPluginApi, hub: Hub, noteOrigin: (origin?: string) => void = () => undefined): void {
  bb.rpc.register(contract, {
    snapshot: (input) => {
      noteOrigin(input.origin);
      return hub.snapshot(input.origin);
    },

    server_create: (input) => hub.createServer(input, input.origin),
    server_update: (input) => hub.updateServer(input, input.origin),
    server_remove: (input) => hub.removeServer(input.id).then(() => ({})),
    server_enabled: async (input) => {
      await hub.setServerEnabled(input.id, input.enabled, input.threadId !== undefined);
      if (!input.threadId) return {};
      return { application: await hub.restartThread(input.threadId, false) };
    },

    server_connect: async (input) => {
      noteOrigin(input.origin);
      // Asking to connect a server that is off means "turn it on": a dead
      // button that waits for the switch first is the worse answer.
      await hub.setServerEnabled(input.id, true);
      return hub.connect(input.id, input.origin);
    },
    refresh_tools: async (input) => {
      if (!input.id) return hub.syncAll(input.origin);
      const result = await hub.syncById(input.id, input.origin);
      return { servers: 1, tools: result.tools, failed: 0 };
    },
    oauth_resolve: (input) => ({ id: hub.resolveOAuthState(input.state) }),
    oauth_complete: (input) => hub.completeOAuth(input.id, input.code, input.origin),

    server_credentials: (input) => hub.credentials(input.id),
    server_sign_out: (input) => hub.signOut(input.id).then(() => ({})),
    server_set_bearer: (input) => {
      noteOrigin(input.origin);
      return hub.setBearer(input.id, input.bearer, input.origin);
    },
    // The Hub endpoint's token is BB's, not the hub's: BB checks it before a
    // request reaches this plugin, and rotating it is BB's `plugin token`.
    hub_token: async (input) => {
      const { token } = await bb.sdk.plugins.token({ pluginId: bb.pluginId, rotate: input.rotate });
      return { token };
    },

    tool_enabled: (input) => ({ updated: hub.setToolEnabled(input.names, input.enabled) }),

    tool_call: async (input) => {
      const outcome = await hub.runTool({
        serverId: input.serverId,
        tool: input.tool,
        arguments: input.arguments,
      });
      return {
        content: outcome.result.content,
        isError: outcome.result.isError,
        durationMs: outcome.durationMs,
      };
    },

    calls: (input) => ({ calls: hub.calls(input.serverId, input.limit) }),

    restart_thread: (input) => hub.restartThread(input.threadId, input.interrupt),
  });
}
