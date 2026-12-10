import { useEffect, useRef, useState } from "react";
import { experimental_Icon as Icon, useBbNavigate, useComposer } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { COARSE_POINTER_PROMPT_ACTION_BUTTON_CLASS } from "@/components/ui/coarse-pointer-sizing";
import { Switch } from "@/components/ui/switch";
import { errorText, useConnect, useSnapshot } from "./data.js";
import { useApi } from "./rpc.js";
import { nextAction, serverState } from "./server-status.js";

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
      className={`shrink-0 gap-1.5 ${COARSE_POINTER_PROMPT_ACTION_BUTTON_CLASS}`}
      aria-label={connected === undefined ? "MCP servers" : `MCP servers, ${connected} connected`}
      aria-haspopup="dialog"
      onClick={() => composer.experimental_openPopup(MCP_POPUP_ID)}
    >
      <Icon name="mcp-hub/mcp" className="size-4" aria-hidden />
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
  const servers = snapshot?.servers ?? [];
  const threadId = composer.scope.kind === "new-thread" ? null : composer.scope.threadId;
  const connect = useConnect(rpc, () => void refresh());

  function manage(subPath?: string): void {
    composer.experimental_closePopup();
    navigate.toPluginPanel("mcp-hub", subPath ? { subPath } : undefined);
  }

  // Restarting a thread while the popup is open dismisses it, so the restart waits until the popup closes.
  // The ref keeps the cleanup on unmount only; an effect keyed on `rpc` would fire on any identity change.
  const changed = useRef(false);
  const restart = useRef<() => void>(() => undefined);
  restart.current = () => {
    if (!changed.current || !threadId) return;
    changed.current = false;
    void rpc.restartThread({ threadId, interrupt: false }).catch(() => undefined);
  };
  useEffect(() => () => restart.current(), []);

  async function toggle(id: string, enabled: boolean): Promise<void> {
    if (pending.includes(id)) return;
    setPending((ids) => [...ids, id]);
    setFailure("");
    setMessage("");
    try {
      await rpc.serverEnabled({ id, enabled });
      if (threadId) {
        changed.current = true;
        setMessage("Applies on the next message.");
      }
    } catch (caught) {
      setFailure(errorText(caught));
    } finally {
      await refresh();
      setPending((ids) => ids.filter((pendingId) => pendingId !== id));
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
              <span className={`min-w-0 flex-1 truncate text-xs ${server.enabled ? "" : "text-muted-foreground"}`} title={server.error ?? server.name}>{server.name}</span>
              {(() => {
                const action = nextAction(server);
                if (!action) return null;
                return (
                  <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs text-amber-700 dark:text-amber-400"
                    disabled={connect.pending !== null}
                    onClick={() => void connect.run(server)}>
                    {connect.pending === server.id ? "Opening…" : action.label}
                  </Button>
                );
              })()}
              <Switch checked={server.enabled} disabled={busy}
                onCheckedChange={(enabled) => void toggle(server.id, enabled)}
                aria-label={`Enable ${server.name} for all threads`} />
            </div>
          );
        })}
      </div>
      <footer className="shrink-0 border-t p-1">
        {(connect.notice && !connect.notice.error ? connect.notice.text : message) && (
          <p role="status" className="px-2 py-0.5 text-xs text-muted-foreground">
            {connect.notice && !connect.notice.error ? connect.notice.text : message}
          </p>
        )}
        {(connect.notice?.error || failure || error) && (
          <p role="alert" className="break-words px-2 py-0.5 text-xs text-destructive">
            {connect.notice?.error ? connect.notice.text : failure || error}
          </p>
        )}
        <div className="flex justify-between gap-1">
          <Button variant="ghost" size="sm" className="h-7 px-2"
            onClick={() => manage(snapshot && servers.length === 0 ? "add" : undefined)}
          >
            {snapshot && servers.length === 0 ? "Add server" : "Manage servers"}
          </Button>
        </div>
      </footer>
    </div>
  );
}
