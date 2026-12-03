import { useCallback, useEffect, useState } from "react";
import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { CallView, ServerView, ToolProblem, ToolView } from "../../contract.js";
import { errorText } from "./data.js";
import { useApi } from "./rpc.js";
import { ServerStatus, serverTarget } from "./server-status.js";

function timeAgo(at: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function ServerDetail(props: {
  server: ServerView | null;
  tools: ToolView[];
  problems: ToolProblem[];
  onClose(): void;
  onEdit(): void;
  onChanged(): void;
  onTest(tool: string | null): void;
}) {
  const rpc = useApi();
  const [calls, setCalls] = useState<CallView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [view, setView] = useState<"tools" | "calls">("tools");
  const [search, setSearch] = useState("");
  const [showRemoved, setShowRemoved] = useState(false);
  const [callsError, setCallsError] = useState<string | null>(null);

  const server = props.server;
  const serverId = server?.id ?? null;

  const loadCalls = useCallback(async () => {
    if (!serverId) return;
    setCallsError(null);
    try {
      setCalls((await rpc.calls({ serverId, limit: 20 })).calls);
    } catch (caught) {
      setCallsError(errorText(caught));
    }
  }, [rpc, serverId]);

  useEffect(() => {
    void loadCalls();
  }, [loadCalls]);

  if (!server) return null;

  async function act(run: () => Promise<unknown>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await run();
      props.onChanged();
      void loadCalls();
    } catch (caught) {
      setError(errorText(caught));
    } finally {
      setBusy(false);
    }
  }

  const tools = props.tools.filter((tool) => tool.serverId === server.id);
  const currentCount = tools.filter((tool) => !tool.missing).length;
  const removedCount = tools.length - currentCount;
  const query = search.trim().toLowerCase();
  const visibleTools = tools.filter((tool) => (showRemoved || !tool.missing)
    && (!query || [tool.upstreamName, tool.title, tool.description].some((value) => value?.toLowerCase().includes(query))));
  const authLabel = { oauth: "OAuth", bearer: "Bearer token", headers: "Custom headers", none: "No authentication" }[server.auth];

  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogContent className="max-h-[88dvh] gap-3 overflow-y-auto p-4 sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 break-words">
            <Icon name="mcp-hub/mcp" className="size-5 shrink-0" aria-hidden />
            {server.name}
          </DialogTitle>
          <DialogDescription className="break-all font-mono text-xs">{serverTarget(server)}</DialogDescription>
        </DialogHeader>

        <div className="space-y-2.5">
          <dl className="grid grid-cols-2 gap-2 rounded-md border bg-muted/25 p-2 text-xs sm:grid-cols-3">
            <div>
              <dt className="mb-1 text-muted-foreground">Connection</dt>
              <dd><ServerStatus server={server} /></dd>
            </div>
            <div>
              <dt className="mb-1 text-muted-foreground">Authentication</dt>
              <dd className="font-medium">{authLabel}</dd>
            </div>
            <div>
              <dt className="mb-1 text-muted-foreground">Last successful refresh</dt>
              <dd className="font-medium">{server.lastSeenAt ? timeAgo(server.lastSeenAt) : "—"}</dd>
            </div>
          </dl>
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="sm"
              variant={server.state === "ready" ? "outline" : "default"}
              disabled={busy || server.refreshing || !server.enabled}
              onClick={() =>
                void act(async () => {
                  const result = await rpc.serverConnect({ id: server.id, origin: window.location.origin });
                  if (result.error && !result.authorizationUrl) throw new Error(result.error);
                })
              }
            >
              {server.state === "needs-auth" ? "Sign in" : server.state === "ready" ? "Reconnect" : "Connect"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || server.refreshing || !server.enabled}
              onClick={() => void act(() => rpc.refreshTools({ id: server.id, origin: window.location.origin }))}
            >
              {server.refreshing ? "Refreshing…" : "Refresh tools"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || currentCount === 0 || !server.enabled}
              onClick={() => props.onTest(null)}
            >
              Test
            </Button>
            <Button size="sm" variant="outline" onClick={props.onEdit}>
              Edit
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive hover:text-destructive"
              disabled={busy}
              onClick={() => {
                if (!window.confirm(`Remove "${server.name}"? Its tools disappear from every thread.`)) return;
                void act(async () => {
                  await rpc.serverRemove({ id: server.id });
                  props.onClose();
                });
              }}
            >
              Remove
            </Button>
          </div>

          {server.error ? (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/5 p-2.5 text-xs">
              <p className="text-amber-700 dark:text-amber-400">{server.error}</p>
              {server.authorizationUrl ? (
                <a
                  className="mt-1 inline-block underline underline-offset-2"
                  href={server.authorizationUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Finish signing in
                </a>
              ) : null}
            </div>
          ) : null}

          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

          <div role="group" aria-label="Server details" className="flex items-center gap-2 border-b pb-2">
            <Button size="sm" variant="ghost" aria-pressed={view === "tools"} onClick={() => setView("tools")}>
              Tools <span className="tabular-nums text-muted-foreground">{currentCount}</span>
            </Button>
            <Button size="sm" variant="ghost" aria-pressed={view === "calls"} onClick={() => setView("calls")}>
              Recent calls
            </Button>
          </div>

          {view === "tools" && <div className="space-y-2">
            {(tools.length > 4 || removedCount > 0) && (
              <div className="flex flex-wrap items-center gap-2">
                <Input aria-label="Search tools" placeholder="Search tools" value={search}
                  onChange={(event) => setSearch(event.target.value)} className="min-w-36 flex-1" />
                {removedCount > 0 && (
                  <label className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
                    <input type="checkbox" checked={showRemoved} onChange={(event) => setShowRemoved(event.target.checked)} />
                    Show removed ({removedCount})
                  </label>
                )}
              </div>
            )}
            {visibleTools.length === 0 && (
              <p className="rounded-lg border border-dashed px-3 py-4 text-sm text-muted-foreground">
                {currentCount > 0 ? "No tools match your search." : "No tools discovered."}
              </p>
            )}
            {visibleTools.map((tool) => {
              const problem = props.problems.find((entry) => entry.name === tool.name)?.reason ?? tool.problem;
              return (
                <div key={tool.name} className="rounded-md border">
                  <div className="flex items-center gap-2 px-2.5 py-1.5">
                    <Switch
                      checked={tool.enabled}
                      disabled={busy || tool.missing || problem !== null}
                      onCheckedChange={(checked) =>
                        void act(() => rpc.toolEnabled({ names: [tool.name], enabled: checked }))
                      }
                      aria-label={`${tool.upstreamName} on`}
                    />
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left"
                      aria-expanded={expanded === tool.name}
                      onClick={() => setExpanded(expanded === tool.name ? null : tool.name)}
                    >
                      <span className="block truncate font-mono text-xs">{tool.upstreamName}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {(tool.title ?? tool.description.slice(0, 100)) || "no description"}
                      </span>
                    </button>
                    {tool.missing ? (
                      <span className="shrink-0 text-[10px] text-amber-600">Removed</span>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 shrink-0 px-1.5 text-[11px]"
                      disabled={busy || tool.missing || problem !== null || !server.enabled}
                      onClick={() => props.onTest(tool.name)}
                    >
                      Test
                    </Button>
                  </div>
                  {expanded === tool.name ? (
                    <div className="space-y-1 border-t px-2.5 py-2">
                      <p className="whitespace-pre-wrap text-[11px] text-muted-foreground">
                        {tool.description || "No description."}
                      </p>
                      {problem ? (
                        <p className="text-[11px] text-amber-600">Not offered to agents: {problem}</p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>}

          {view === "calls" && <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs text-muted-foreground">Last 20 calls</p>
              <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[11px]" onClick={() => void loadCalls()}>
                Refresh
              </Button>
            </div>
            {callsError && <p role="alert" className="text-sm text-destructive">{callsError}</p>}
            {calls.length === 0 ? (
              <p className="text-xs text-muted-foreground">No calls yet.</p>
            ) : (
              <div className="divide-y rounded-md border">
                {calls.map((call) => (
                  <div key={call.id} className="px-2.5 py-1.5 text-[11px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono">{call.tool}</span>
                      <span className={call.ok ? "text-emerald-600" : "text-destructive"}>
                        {call.ok ? "ok" : "failed"}, {call.durationMs}ms, {timeAgo(call.at)}
                      </span>
                    </div>
                    {call.error ? <p className="text-muted-foreground">{call.error}</p> : null}
                  </div>
                ))}
              </div>
            )}
          </div>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
