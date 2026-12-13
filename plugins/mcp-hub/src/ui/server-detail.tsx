import { useCallback, useEffect, useMemo, useState } from "react";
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
import { ServerCredentials } from "./credentials.js";
import { currentOrigin, errorText, useConnect } from "./data.js";
import { useApi } from "./rpc.js";
import { nextAction, plural, serverState, serverTarget } from "./server-status.js";
import { estimateToolDefinitionTokens, formatEstimatedTokens } from "./token-estimate.js";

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
  includedToolNames: ReadonlySet<string>;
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
  const [view, setView] = useState<"tools" | "calls" | "credentials">("tools");
  const [search, setSearch] = useState("");
  const [showRemoved, setShowRemoved] = useState(false);
  const [callsError, setCallsError] = useState<string | null>(null);

  const server = props.server;
  const serverId = server?.id ?? null;
  const tools = useMemo(
    () => server ? props.tools.filter((tool) => tool.serverId === server.id) : [],
    [props.tools, server?.id],
  );
  const toolEstimates = useMemo(
    () => new Map(tools.map((tool) => [tool.name, server ? estimateToolDefinitionTokens(server, tool) : 0])),
    [server, tools],
  );
  const connect = useConnect(rpc, props.onChanged);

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

  const currentCount = tools.filter((tool) => !tool.missing).length;
  const removedCount = tools.length - currentCount;
  const query = search.trim().toLowerCase();
  const visibleTools = tools.filter((tool) => (showRemoved || !tool.missing)
    && (!query || [tool.upstreamName, tool.title, tool.description].some((value) => value?.toLowerCase().includes(query))));
  const authLabel = { oauth: "OAuth sign-in", bearer: "Bearer token", headers: "Custom headers", none: "No auth" }[server.auth];
  const state = serverState(server);
  const action = nextAction(server);
  const statusDetail = !server.enabled
    ? "Off. Agents can't use its tools."
    : server.state === "needs-auth"
      ? `Sign in to ${serverTarget(server)} so agents can use its tools.`
      : server.state === "failed"
        ? (server.error ?? "The last connection attempt failed.")
        : server.state === "ready"
          ? `${plural(currentCount, "tool")} · refreshed ${server.lastSeenAt ? timeAgo(server.lastSeenAt) : "just now"}`
          : "Not connected yet.";

  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogContent className="max-h-[88dvh] gap-3 overflow-y-auto p-4 sm:max-w-2xl">
        <DialogHeader className="pr-8">
          <div className="flex items-center gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-background text-muted-foreground">
              <Icon name={server.transport === "stdio" ? "Terminal" : "mcp-hub/mcp"} fallback="mcp-hub/mcp" className="size-4" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <DialogTitle className="truncate">{server.name}</DialogTitle>
              <DialogDescription className="truncate font-mono text-xs">{serverTarget(server)} · {authLabel}</DialogDescription>
            </div>
            <Switch checked={server.enabled} disabled={busy}
              onCheckedChange={(enabled) => void act(() => rpc.serverEnabled({ id: server.id, enabled }))}
              aria-label={`${server.enabled ? "Turn off" : "Turn on"} ${server.name}`} />
          </div>
        </DialogHeader>

        <div className="space-y-3">
          <div className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border px-3 py-2.5 ${
            state.tone === "warn" ? "border-amber-500/40 bg-amber-500/5" : "bg-muted/30"}`}>
            <div className="min-w-0 flex-1">
              <p className={`flex items-center gap-1.5 text-sm font-medium ${state.text}`}>
                <span className={`size-1.5 shrink-0 rounded-full ${state.dot}`} aria-hidden />
                {connect.pending ? "Connecting…" : state.label}
              </p>
              <p className="text-xs text-muted-foreground">{statusDetail}</p>
            </div>
            {action ? (
              <Button size="sm" disabled={busy || connect.pending !== null} onClick={() => void connect.run(server)}>
                {connect.pending ? "Opening…" : action.label}
              </Button>
            ) : server.enabled && state.tone === "ok" ? (
              <Button size="sm" variant="outline" disabled={busy || server.refreshing}
                onClick={() => void act(() => rpc.refreshTools({ id: server.id, origin: currentOrigin() }))}>
                <Icon name="RefreshCw" className={`size-3.5 ${server.refreshing ? "motion-safe:animate-spin" : ""}`} aria-hidden />
                {server.refreshing ? "Refreshing…" : "Refresh"}
              </Button>
            ) : null}
          </div>

          {(error || connect.notice) && (
            <p role={error || connect.notice?.error ? "alert" : "status"}
              className={`text-sm ${error || connect.notice?.error ? "text-destructive" : "text-muted-foreground"}`}>
              {error ?? connect.notice?.text}
            </p>
          )}

          <div role="tablist" aria-label="Server details" className="flex items-center gap-4 border-b">
            {([["tools", "Tools"], ["calls", "Recent calls"], ["credentials", "Credentials"]] as const).map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={view === id}
                className={`-mb-px border-b-2 px-0.5 pb-2 text-sm transition-colors ${view === id
                  ? "border-foreground font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"}`}
                onClick={() => setView(id)}>
                {label}{id === "tools" && <span className="ml-1.5 tabular-nums text-muted-foreground">{currentCount}</span>}
              </button>
            ))}
            <span className="flex-1" />
            {view === "tools" && currentCount > 0 && server.enabled && (
              <Button size="sm" variant="ghost" className="mb-1 h-7" disabled={busy} onClick={() => props.onTest(null)}>
                <Icon name="Play" className="size-3.5" aria-hidden />
                Try a tool
              </Button>
            )}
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
              const estimate = toolEstimates.get(tool.name) ?? 0;
              const estimateStatus = problem || tool.missing
                ? "not offered"
                : !tool.enabled
                  ? "if enabled"
                  : !server.enabled || server.state !== "ready"
                    ? "if connected"
                    : !props.includedToolNames.has(tool.name)
                      ? "outside the 256-tool limit"
                      : null;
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
                      <p className="text-[11px] text-muted-foreground"
                        title="Approximate UTF-8 size estimate; provider tokenizers and tool formatting vary.">
                        ~{formatEstimatedTokens(estimate)} estimated tokens for this tool definition
                        {estimateStatus ? ` · ${estimateStatus}` : ""}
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

          {view === "credentials" && (
            <ServerCredentials server={server} onEdit={props.onEdit} onChanged={props.onChanged} />
          )}

          <div className="flex items-center gap-1 border-t pt-3">
            <Button size="sm" variant="ghost" onClick={props.onEdit}>
              <Icon name="Edit" className="size-3.5" aria-hidden />
              Edit
            </Button>
            <span className="flex-1" />
            <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={busy}
              onClick={() => {
                if (!window.confirm(`Remove "${server.name}"? Its tools disappear from every thread.`)) return;
                void act(async () => {
                  await rpc.serverRemove({ id: server.id });
                  props.onClose();
                });
              }}>
              Remove server
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
