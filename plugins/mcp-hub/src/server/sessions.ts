// BB resolves configure() on every submit, but a warm provider can ignore the
// result. Compare what it has with the current selection *before* admitting a
// new turn, and release the ones that have not caught up by themselves.
import type { BbPluginApi, MessageDispatchHookDecision } from "@get-bb/plugin-sdk";
import type { AgentCatalog } from "./selection.js";

interface SessionDeps {
  catalog(): AgentCatalog;
  discovering(): boolean;
  /** The revision an agent last read over MCP, for threads that use it. */
  listed(threadId: string): string | undefined;
  /** Waits briefly for an agent that was just told the list changed. */
  settle(threadId: string): Promise<void>;
  revoke(threadId: string): void;
  log: { warn(message: string): void };
}

const proceed = { action: "proceed" } as const;
function wait(reason: string): MessageDispatchHookDecision {
  return { action: "wait", reason, recheckAt: Date.now() + 1500 };
}

export function registerSessions(bb: BbPluginApi, deps: SessionDeps) {
  // Absent means a thread may predate this plugin load. null means BB
  // confirmed the runtime is gone, so its next configure can take any list.
  const loaded = new Map<string, string | null>();
  const releasing = new Map<string, string>();
  const background = new Set<string>();
  const failed = new Set<string>();
  let waitingForDiscovery = false;

  // An MCP agent reads changes while it runs, so what it last read wins. One
  // that does not (Codex without mcp_tool_list_changed) stays behind and is
  // released like any other.
  function stale(id: string): boolean {
    const previous = deps.listed(id) ?? loaded.get(id);
    if (previous === null) return false;
    const current = deps.catalog();
    return previous === undefined ? current.configured : previous !== current.revision;
  }

  function recheck(): void {
    void bb.experimental_hooks.recheck("message.dispatch").catch(() => {
      // The queued row also has a recheckAt in case this wake is lost.
    });
  }

  bb.experimental_hooks.on("message.dispatch", ({ thread, attempt, queuedMessages }) => {
    if (attempt !== "start-turn" || thread.archivedAt !== null || thread.deletedAt !== null) return proceed;
    const id = thread.id;
    if (thread.status !== "pending" && thread.status !== "idle" && thread.status !== "error") return proceed;
    if (queuedMessages.some((row) => failed.delete(row.id))) return proceed;
    if (deps.discovering()) {
      waitingForDiscovery = true;
      return wait("MCP Hub is reading the updated tool list.");
    }
    if (thread.status === "pending" || !thread.environmentId) return proceed;
    try {
      if (!releasing.has(id) && !stale(id)) return proceed;
      if (thread.activeBackgroundAgentCount || background.has(id)) {
        return wait("Waiting for background work to finish before refreshing MCP tools.");
      }
      return wait("Refreshing this thread’s MCP tools.");
    } catch (error) {
      deps.log.warn(`Could not check MCP tools for "${id}": ${String(error)}`);
      return proceed;
    }
  });

  // Network calls must stay outside BB's server-wide dispatch lock. Start
  // only once BB has actually queued a message on our wait.
  bb.events.on("message.queued", async ({ entry }) => {
    if (entry.waitingOn?.kind !== "plugin" || entry.waitingOn.pluginId !== bb.pluginId) return;
    const id = entry.threadId;
    if (releasing.has(id) || deps.discovering()) return;
    releasing.set(id, entry.id);
    try {
      await deps.settle(id);
      if (!stale(id)) return;
      const { backgroundTasks } = await bb.sdk.threads.experimental_backgroundTasks.list({ threadId: id });
      const thread = await bb.sdk.threads.get({ threadId: id });
      if (releasing.get(id) !== entry.id || thread.archivedAt !== null || thread.deletedAt !== null ||
          (thread.status !== "idle" && thread.status !== "error") || !thread.environmentId) return;
      if (thread.activeBackgroundAgentCount || backgroundTasks.length > 0) {
        background.add(id);
        return;
      }
      background.delete(id);
      if (deps.discovering() || !stale(id)) return;
      const result = await bb.sdk.threads.stop({ threadId: id });
      if (result.progress !== "complete") throw new Error("BB did not confirm the runtime was released.");
      if (releasing.get(id) === entry.id) {
        loaded.set(id, null);
        deps.revoke(id);
      }
    } catch (error) {
      // A broken provider must not strand a message or trigger a stop loop.
      // Leave the old revision in place so a later send can try again.
      if (releasing.get(id) === entry.id) failed.add(entry.id);
      deps.log.warn(`Could not refresh MCP tools for "${id}": ${String(error)}`);
    } finally {
      if (releasing.get(id) === entry.id) {
        releasing.delete(id);
        if (!background.has(id)) recheck();
      }
    }
  });

  function forget({ thread }: { thread: { id: string } }): void {
    loaded.delete(thread.id);
    releasing.delete(thread.id);
    background.delete(thread.id);
    deps.revoke(thread.id);
  }
  bb.events.on("thread.archived", forget);
  bb.events.on("thread.deleted", forget);
  bb.events.on("message.cancelled", ({ entry }) => {
    if (releasing.get(entry.threadId) === entry.id) releasing.delete(entry.threadId);
    failed.delete(entry.id);
  });
  bb.onDispose(() => { releasing.clear(); });

  return {
    configured(id: string, revision: string) {
      if (loaded.get(id) == null) loaded.set(id, revision);
    },
    changed() {
      if (waitingForDiscovery && !deps.discovering()) {
        waitingForDiscovery = false;
        recheck();
      }
    },
  };
}
