import { useCallback, useEffect, useRef, useState } from "react";
import { experimental_Icon as Icon, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { ServerView, ToolProblem, ToolView } from "../../contract.js";
import { connectServer, currentOrigin, errorText, useSnapshot } from "./data.js";
import { useApi } from "./rpc.js";
import { ServerDetail } from "./server-detail.js";
import { ServerFormDialog } from "./server-form.js";
import { ToolTestDialog } from "./tool-test.js";
import { ServerStatus, serverTarget } from "./server-status.js";

function OAuthCallback({ onDone }: { onDone(): void }) {
  const rpc = useApi();
  const [message, setMessage] = useState("Finishing sign-in…");
  const [failed, setFailed] = useState(false);
  // The provider's redirect puts ?code&state in the browser URL; the panel's `subPath` is the path only.
  // Read once and run once: success strips the code from the URL, so a second run would find none.
  const params = useRef(new URLSearchParams(window.location.search));
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const code = params.current.get("code");
    const state = params.current.get("state");
    const error = params.current.get("error_description") ?? params.current.get("error");

    void (async () => {
      if (error) {
        setFailed(true);
        setMessage(`The provider refused the sign-in: ${error}`);
        return;
      }
      if (!code) {
        setFailed(true);
        setMessage("This sign-in link has no authorization code.");
        return;
      }
      try {
        const found = state ? await rpc.oauthResolve({ state }) : { id: null };
        if (!found.id) {
          setFailed(true);
          setMessage("This sign-in was already finished, or it belongs to another BB server.");
          return;
        }
        const result = await rpc.oauthComplete({
          id: found.id,
          code,
          ...(currentOrigin() ? { origin: currentOrigin() } : {}),
        });
        if (result.error) {
          setFailed(true);
          setMessage(result.error);
          return;
        }
        setMessage(`Connected. ${result.tools} tool${result.tools === 1 ? "" : "s"} found.`);
        // Strip the code from the URL so a refresh does not replay it.
        window.history.replaceState(null, "", window.location.pathname);
        setTimeout(onDone, 700);
      } catch (caught) {
        setFailed(true);
        setMessage(errorText(caught));
      }
    })();
  }, [rpc, onDone]);

  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="max-w-sm space-y-3 text-center">
        <p role={failed ? "alert" : "status"} className={`text-sm ${failed ? "text-destructive" : ""}`}>{message}</p>
        <Button variant="outline" size="sm" onClick={onDone}>
          Back to servers
        </Button>
      </div>
    </div>
  );
}

export function McpPanel({ subPath }: { subPath: string }) {
  const rpc = useApi();
  const navigate = useBbNavigate();
  const { snapshot, error, loading, refresh } = useSnapshot();
  const [editing, setEditing] = useState<ServerView | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [testing, setTesting] = useState<{ server: ServerView; tool: string | null } | null>(null);
  const [busy, setBusy] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [refreshing, setRefreshing] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const goToPanel = useCallback(() => navigate.toPluginPanel("mcp-hub", { replace: true }), [navigate]);
  const addingFromMenu = subPath === "add";
  const serverRoute = subPath.startsWith("servers/") ? subPath.slice("servers/".length) : null;

  if (subPath.startsWith("oauth/callback")) {
    return <OAuthCallback onDone={goToPanel} />;
  }

  const servers = snapshot?.servers ?? [];
  const tools: ToolView[] = snapshot?.tools ?? [];
  const problems: ToolProblem[] = snapshot?.problems ?? [];
  const enabled = servers.filter((server) => server.enabled).length;
  const term = query.trim().toLowerCase();
  const visible = servers.filter((server) => {
    if (statusFilter === "enabled" && !server.enabled) return false;
    if (statusFilter === "attention" && (!server.enabled || !["needs-auth", "failed"].includes(server.state))) return false;
    if (statusFilter === "off" && server.enabled) return false;
    return !term || [server.name, serverTarget(server)].some((value) => value.toLowerCase().includes(term));
  });

  async function toggle(server: ServerView, enabled: boolean): Promise<void> {
    setBusy((ids) => [...ids, server.id]);
    setFeedback(null);
    try {
      await rpc.serverEnabled({ id: server.id, enabled });
      await refresh();
    } catch (caught) {
      setFeedback({ text: errorText(caught), error: true });
    } finally {
      setBusy((ids) => ids.filter((id) => id !== server.id));
    }
  }

  async function signIn(server: ServerView): Promise<void> {
    setBusy((ids) => [...ids, server.id]);
    setFeedback(null);
    try {
      await connectServer(rpc, server.id);
    } catch (caught) {
      setFeedback({ text: errorText(caught), error: true });
    } finally {
      setBusy((ids) => ids.filter((id) => id !== server.id));
    }
  }

  async function refreshAll(): Promise<void> {
    setRefreshing(true);
    setFeedback(null);
    try {
      const result = await rpc.refreshTools({ origin: currentOrigin() });
      const text = result.failed
        ? `${result.failed} ${result.failed === 1 ? "server needs" : "servers need"} attention.`
        : `Refreshed ${result.tools} ${result.tools === 1 ? "tool" : "tools"}.`;
      setFeedback({ text, error: result.failed > 0 });
    } catch (caught) {
      setFeedback({ text: errorText(caught), error: true });
    } finally {
      await refresh();
      setRefreshing(false);
    }
  }

  function addServer(): void {
    setEditing(null);
    setFormOpen(true);
  }

  const openServer = servers.find((server) => serverRoute
    ? encodeURIComponent(server.id) === serverRoute
    : server.id === openId) ?? null;
  const missingServer = serverRoute && snapshot && !openServer;

  return (
    <div className="h-full overflow-y-auto">
      <main className="@container w-full max-w-4xl space-y-3 p-3">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-base font-semibold">MCP servers</h1>
            {snapshot && servers.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {enabled} of {servers.length} servers enabled
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={refreshing || enabled === 0}
              onClick={() => void refreshAll()}
            >
              {refreshing ? "Refreshing…" : "Refresh all"}
            </Button>
            <Button type="button" size="sm" onClick={addServer}>Add server</Button>
          </div>
        </header>

        {missingServer && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2">
            <p role="status" className="text-sm text-muted-foreground">This server is no longer configured.</p>
            <Button variant="ghost" size="sm" onClick={goToPanel}>Back to servers</Button>
          </div>
        )}

        {snapshot?.truncated && (
          <p className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm text-amber-700 dark:text-amber-400">
            New sessions can receive up to 256 tools. Turn off tools you rarely use to make room.
          </p>
        )}
        {feedback && (
          <p role={feedback.error ? "alert" : "status"} className={`text-sm ${feedback.error ? "text-destructive" : "text-muted-foreground"}`}>
            {feedback.text}
          </p>
        )}
        {error && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2">
            <p role="alert" className="text-sm text-destructive">{error}</p>
            <Button variant="ghost" size="sm" onClick={() => void refresh()}>Retry loading</Button>
          </div>
        )}

        {loading && !snapshot && <p role="status" className="text-sm text-muted-foreground">Loading servers…</p>}
        {snapshot && servers.length === 0 && (
          <div className="flex flex-col items-center gap-1 rounded-md border border-dashed p-5 text-center">
            <Icon name="mcp-hub/mcp" className="size-7 text-muted-foreground" aria-hidden />
            <h2 className="text-sm font-semibold">No MCP servers configured</h2>
            <p className="text-sm text-muted-foreground">Add a remote endpoint or a local command.</p>
          </div>
        )}

        {servers.length > 0 && (
          <section aria-label="Configured servers" className="overflow-hidden rounded-md border bg-card">
            {servers.length > 1 && (
              <div className="flex flex-wrap items-center gap-2 border-b bg-muted/25 p-2">
                <Input aria-label="Search servers" placeholder="Search servers" value={query}
                  onChange={(event) => setQuery(event.target.value)} className="min-w-32 flex-1" />
                <select aria-label="Filter by status" className="h-8 rounded-md border border-input bg-background px-2.5 text-xs focus-visible:ring-2 focus-visible:ring-ring"
                  value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}
                >
                  <option value="all">All statuses</option>
                  <option value="enabled">Enabled</option>
                  <option value="attention">Needs attention</option>
                  <option value="off">Off</option>
                </select>
              </div>
            )}
            {visible.length > 0 ? (
              <ul className="divide-y">
                {visible.map((server) => (
                  <li key={server.id} className="flex items-center gap-2 px-2 py-0.5">
                    <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded px-1.5 py-1.5 text-left hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => setOpenId(server.id)}
                    >
                      <span className="hidden size-6 shrink-0 items-center justify-center text-muted-foreground @min-[520px]:inline-flex">
                        <Icon name={server.transport === "stdio" ? "Terminal" : "mcp-hub/mcp"} fallback="mcp-hub/mcp" className="size-4" aria-hidden />
                      </span>
                      <span className="grid min-w-0 flex-1 gap-x-2 @min-[520px]:grid-cols-[minmax(0,1fr)_minmax(0,12rem)] @min-[520px]:items-center">
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold">{server.name}</span>
                          <span className="block truncate text-xs text-muted-foreground">{serverTarget(server)}</span>
                        </span>
                        <span className="flex flex-wrap items-center gap-x-2 @min-[520px]:justify-end">
                          <ServerStatus server={server} />
                          {server.toolCount !== null && (
                            <span className="min-w-12 text-xs tabular-nums text-muted-foreground @min-[520px]:text-right">
                              {server.toolCount} {server.state !== "ready" && server.toolCount > 0 ? "cached " : ""}
                              {server.toolCount === 1 ? "tool" : "tools"}
                            </span>
                          )}
                        </span>
                      </span>
                      <Icon name="ChevronRight" className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    </button>
                    {server.enabled && server.state === "needs-auth" && (
                      <Button size="sm" className="shrink-0" disabled={busy.includes(server.id)}
                        onClick={() => void signIn(server)}
                      >
                        Sign in
                      </Button>
                    )}
                    <Switch checked={server.enabled} disabled={busy.includes(server.id)}
                      onCheckedChange={(checked) => void toggle(server, checked)}
                      aria-label={`${server.name} on`} />
                  </li>
                ))}
              </ul>
            ) : (
              <div className="space-y-2 p-5 text-sm text-muted-foreground">
                <p>No servers match these filters.</p>
                <Button variant="outline" size="sm" onClick={() => { setQuery(""); setStatusFilter("all"); }}>
                  Clear filters
                </Button>
              </div>
            )}
          </section>
        )}
      </main>

      <ServerDetail
        key={openServer?.id ?? "closed"}
        server={openServer}
        tools={tools}
        problems={problems}
        onClose={() => {
          setOpenId(null);
          if (serverRoute) goToPanel();
        }}
        onEdit={() => {
          if (!openServer) return;
          setEditing(openServer);
          setFormOpen(true);
        }}
        onChanged={() => void refresh()}
        onTest={(tool) => {
          if (!openServer) return;
          setTesting({ server: openServer, tool });
        }}
      />

      <ServerFormDialog
        open={formOpen || addingFromMenu}
        onOpenChange={(open) => {
          setFormOpen(open);
          if (!open) {
            setEditing(null);
            if (addingFromMenu) goToPanel();
          }
        }}
        server={editing}
        onSaved={() => void refresh()}
      />

      {testing ? (
        <ToolTestDialog
          key={`${testing.server.id}-${testing.tool ?? "any"}`}
          open
          onOpenChange={(open) => {
            if (!open) {
              setTesting(null);
              void refresh();
            }
          }}
          server={testing.server}
          tools={tools.filter((tool) => tool.serverId === testing.server.id)}
          initialTool={testing.tool}
        />
      ) : null}
    </div>
  );
}
