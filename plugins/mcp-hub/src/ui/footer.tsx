import { useState } from "react";
import { experimental_Icon as Icon, useBbNavigate, useComposer } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { errorText, useSnapshot } from "./data.js";
import { useApi } from "./rpc.js";
import { serverState } from "./server-status.js";

export const MCP_POPUP_ID = "servers";

export function McpComposerAction() {
  const composer = useComposer();
  const { snapshot } = useSnapshot();
  const connected = snapshot?.servers.filter((server) => server.enabled && server.state === "ready").length;

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-6 shrink-0 gap-1 px-1.5 focus-visible:ring-2 [&_svg]:size-3.5"
      aria-label={connected === undefined ? "MCP servers" : `MCP servers, ${connected} connected`}
      aria-haspopup="dialog"
      onClick={() => composer.experimental_openPopup(MCP_POPUP_ID)}
    >
      <Icon name="mcp-hub/mcp" className="size-3.5" aria-hidden />
      <span aria-hidden className="tabular-nums text-muted-foreground">{connected ?? "–"}</span>
    </Button>
  );
}

export function McpComposerPopup() {
  const composer = useComposer();
  const navigate = useBbNavigate();
  const rpc = useApi();
  const { snapshot, error, loading, refresh } = useSnapshot();
  const [pending, setPending] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const [applying, setApplying] = useState(false);
  const servers = snapshot?.servers ?? [];
  const threadId = composer.scope.kind === "new-thread" ? null : composer.scope.threadId;

  function manage(subPath?: string): void {
    composer.experimental_closePopup();
    navigate.toPluginPanel("mcp-hub", subPath ? { subPath } : undefined);
  }

  async function toggle(id: string, enabled: boolean): Promise<void> {
    setPending((ids) => [...ids, id]);
    setFailure("");
    setMessage("");
    try {
      const { application } = await rpc.serverEnabled({ id, enabled, threadId: threadId ?? undefined });
      if (application?.deferred) setMessage("Applies after this turn.");
      else if (application?.restarted) setMessage("Applies on the next message.");
      else if (application) setFailure("Could not refresh this thread.");
    } catch (caught) {
      setFailure(errorText(caught));
    } finally {
      await refresh();
      setPending((ids) => ids.filter((pendingId) => pendingId !== id));
    }
  }

  async function apply(): Promise<void> {
    if (!threadId) return;
    setApplying(true);
    setFailure("");
    setMessage("");
    try {
      const result = await rpc.restartThread({ threadId, interrupt: false });
      if (result.deferred) setMessage("Applies after this turn.");
      else if (result.restarted) setMessage("Applies on the next message.");
      else setFailure("Could not refresh this thread.");
    } catch (caught) {
      setFailure(errorText(caught));
    } finally {
      setApplying(false);
    }
  }

  return (
    <div className="flex max-h-[min(19rem,60dvh)] w-full min-w-0 flex-col">
      <div className="min-h-0 overflow-y-auto overscroll-contain p-1">
        {loading && !snapshot && <p className="px-2 py-1 text-xs text-muted-foreground">Loading servers…</p>}
        {!snapshot && error && (
          <Button variant="ghost" size="sm" className="h-7" onClick={() => void refresh()}>Retry loading</Button>
        )}
        {snapshot && servers.length === 0 && (
          <p className="px-2 py-1 text-xs text-muted-foreground">No servers configured.</p>
        )}
        {servers.map((server) => {
          const state = serverState(server);
          const busy = pending.includes(server.id);
          return (
            <div key={server.id} className="flex min-h-7 items-center gap-2 rounded px-2 py-0.5 hover:bg-muted/50">
              <span className={`size-1.5 shrink-0 rounded-full ${state.dot}`}
                role="img" aria-label={state.label} title={server.error ?? state.label} />
              <span className="min-w-0 flex-1 truncate text-xs" title={server.name}>{server.name}</span>
              <Switch checked={server.enabled} disabled={busy}
                onCheckedChange={(enabled) => void toggle(server.id, enabled)}
                aria-label={`Enable ${server.name} for all threads`} />
            </div>
          );
        })}
      </div>
      <footer className="shrink-0 border-t p-1">
        {message && <p role="status" className="px-2 py-0.5 text-xs text-muted-foreground">{message}</p>}
        {(failure || error) && <p role="alert" className="break-words px-2 py-0.5 text-xs text-destructive">{failure || error}</p>}
        <div className="flex justify-between gap-1">
          <Button variant="ghost" size="sm" className="h-7 px-2"
            onClick={() => manage(snapshot && servers.length === 0 ? "add" : undefined)}
          >
            {snapshot && servers.length === 0 ? "Add server" : "Manage servers"}
          </Button>
          {threadId && failure && (
            <Button variant="ghost" size="sm" className="h-7 px-2" disabled={applying || pending.length > 0}
              onClick={() => void apply()}
            >
              {applying ? "Applying…" : "Retry applying"}
            </Button>
          )}
        </div>
      </footer>
    </div>
  );
}
