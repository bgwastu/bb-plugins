import { useState } from "react";
import { experimental_Icon as Icon, useBbNavigate, useComposer } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { ServerView } from "../../contract.js";
import { currentOrigin, errorText, useSnapshot } from "./data.js";
import { useApi } from "./rpc.js";
import { ServerStatus } from "./server-status.js";

export const MCP_POPUP_ID = "servers";

export function McpComposerAction() {
  const composer = useComposer();
  const { snapshot } = useSnapshot();
  const on = snapshot?.servers.filter((server) => server.enabled).length ?? 0;

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-7 gap-1.5 px-2 focus-visible:ring-2"
      aria-label="MCP servers"
      aria-haspopup="dialog"
      onClick={() => composer.experimental_openPopup(MCP_POPUP_ID)}
    >
      <Icon name="mcp-hub/mcp" className="size-3.5" aria-hidden />
      MCP
      <span aria-hidden className="min-w-[2ch] text-center tabular-nums text-muted-foreground">
        {snapshot ? on : "–"}
      </span>
      <Icon name="ChevronDown" className="size-3 text-muted-foreground" aria-hidden />
    </Button>
  );
}

export function McpComposerPopup() {
  const composer = useComposer();
  const navigate = useBbNavigate();
  const rpc = useApi();
  const { snapshot, error, loading, refresh } = useSnapshot();
  const [pending, setPending] = useState<string[]>([]);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const [applying, setApplying] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const servers = snapshot?.servers ?? [];
  const on = servers.filter((server) => server.enabled).length;
  const threadId = composer.scope.kind === "new-thread" ? null : composer.scope.threadId;

  function manage(subPath?: string): void {
    composer.experimental_closePopup();
    navigate.toPluginPanel("mcp-hub", subPath ? { subPath } : undefined);
  }

  async function runForServer(server: ServerView, run: () => Promise<void>): Promise<void> {
    setPending((ids) => [...ids, server.id]);
    setRowErrors((errors) => ({ ...errors, [server.id]: "" }));
    try {
      await run();
    } catch (caught) {
      setRowErrors((errors) => ({ ...errors, [server.id]: errorText(caught) }));
    } finally {
      await refresh();
      setPending((ids) => ids.filter((id) => id !== server.id));
    }
  }

  async function refreshTools(): Promise<void> {
    setRefreshing(true);
    setFailure("");
    setMessage("");
    try {
      const result = await rpc.refreshTools({ origin: currentOrigin() });
      if (result.failed) {
        setFailure(`Could not refresh ${result.failed} ${result.failed === 1 ? "server" : "servers"}.`);
      } else {
        setMessage(`${result.tools} ${result.tools === 1 ? "tool" : "tools"} refreshed.`);
      }
    } catch (caught) {
      setFailure(errorText(caught));
    } finally {
      await refresh();
      setRefreshing(false);
    }
  }

  async function apply(): Promise<void> {
    if (!threadId) return;
    setApplying(true);
    setFailure("");
    setMessage("");
    try {
      const result = await rpc.restartThread({ threadId, interrupt: false });
      setMessage(result.deferred
        ? "The tool list will apply after this turn."
        : result.restarted ? "The latest tools will load on the next message." : "This thread could not be refreshed.");
    } catch (caught) {
      setFailure(errorText(caught));
    } finally {
      setApplying(false);
    }
  }

  return (
    <div className="flex max-h-[min(28rem,65dvh)] w-full min-w-0 flex-col sm:w-[22rem]">
      <header className="flex shrink-0 items-center gap-2 border-b px-3 py-2.5">
        <Icon name="mcp-hub/mcp" className="size-4 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">MCP servers</h2>
          {snapshot && <p className="text-xs text-muted-foreground">{on} of {servers.length} enabled</p>}
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={refreshing || on === 0}
          onClick={() => void refreshTools()}
        >
          {refreshing ? "Refreshing…" : "Refresh tools"}
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-1.5">
        {loading && !snapshot && <p className="px-2 py-4 text-sm text-muted-foreground">Loading servers…</p>}
        {!snapshot && error && <Button variant="ghost" size="sm" onClick={() => void refresh()}>Retry loading</Button>}
        {snapshot && servers.length === 0 && (
          <div className="space-y-2 px-2 py-4">
            <p className="text-sm text-muted-foreground">No MCP servers configured.</p>
            <Button variant="outline" size="sm" onClick={() => manage("add")}>Add server</Button>
          </div>
        )}
        {servers.map((server) => {
          const busy = pending.includes(server.id);
          const needsAttention = server.enabled && (server.state === "needs-auth" || server.state === "failed");
          const issue = rowErrors[server.id] || (needsAttention ? server.error : null);
          return (
            <div key={server.id} className="rounded-md px-2 py-2 hover:bg-muted/45">
              <div className="flex min-h-8 items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium">{server.name}</p>
                  <div className="text-xs text-muted-foreground">
                    {busy ? "Updating…" : <ServerStatus server={server} />}
                    {server.enabled && server.toolCount !== null && ` · ${server.toolCount} ${server.toolCount === 1 ? "tool" : "tools"}`}
                  </div>
                </div>
                <Switch
                  checked={server.enabled}
                  disabled={busy}
                  onCheckedChange={(enabled) => void runForServer(server, async () => {
                    await rpc.serverEnabled({ id: server.id, enabled });
                  })}
                  aria-label={`Enable ${server.name} for all threads`}
                />
              </div>
              {issue && <p className="mt-1 break-words text-xs text-destructive">{issue}</p>}
              {needsAttention && (
                server.authorizationUrl ? (
                  <Button asChild size="sm" variant="link" className="h-7 px-0">
                    <a href={server.authorizationUrl} target="_blank" rel="noreferrer">Finish signing in</a>
                  </Button>
                ) : (
                  <Button size="sm" variant="link" className="h-7 px-0" disabled={busy || server.refreshing}
                    onClick={() => void runForServer(server, async () => {
                      const result = await rpc.serverConnect({ id: server.id, origin: currentOrigin() });
                      if (result.error && !result.authorizationUrl) throw new Error(result.error);
                    })}
                  >
                    {server.state === "needs-auth" ? "Sign in" : "Reconnect"}
                  </Button>
                )
              )}
            </div>
          );
        })}
      </div>

      <footer className="shrink-0 border-t px-3 py-2">
        {message && <p role="status" className="mb-1.5 text-xs text-muted-foreground">{message}</p>}
        {(failure || error) && <p role="alert" className="mb-1.5 text-xs text-destructive">{failure || error}</p>}
        <div className="flex flex-wrap items-center justify-between gap-1">
          <Button variant="ghost" size="sm" onClick={() => manage()}>Manage servers</Button>
          {threadId && servers.length > 0 && (
            <Button variant="outline" size="sm" disabled={applying || refreshing || pending.length > 0}
              onClick={() => void apply()}
            >
              {applying ? "Applying…" : "Apply to this thread"}
            </Button>
          )}
        </div>
      </footer>
    </div>
  );
}
