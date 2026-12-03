// Background work: connect at startup, then a sweep as a backstop.
//
// Connecting at startup is what makes a server added in the panel usable
// without a reload, and what turns a dead grant into a recorded error while
// nobody is waiting on an answer. The cron is not the mechanism any more; it
// is the safety net for a server that never said `tools/list_changed` and
// whose tools moved under us.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Hub } from "./hub.js";

export interface ServicesDeps {
  hub: Hub;
  log: { warn(message: string): void };
}

/** Resolves when `signal` aborts, which is how a service stays alive. */
function untilAborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

export function registerServices(bb: BbPluginApi, deps: ServicesDeps): void {
  bb.background.service("connections", {
    async start(signal) {
      // Use the same limited concurrency as a manual refresh so one slow
      // server does not delay every other server's initial tool discovery.
      if (!signal.aborted) void deps.hub.syncAll().catch((error: unknown) => {
        deps.log.warn(`Could not check MCP connections at startup: ${String(error)}`);
      });
      await untilAborted(signal);
    },
  });

  bb.background.schedule("catalog-refresh", "*/17 * * * *", async () => {
    const result = await deps.hub.syncAll();
    if (result.failed > 0) {
      deps.log.warn(`${result.failed} MCP server(s) could not be read during the catalog refresh`);
    }
  });
}
