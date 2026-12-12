import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { experimental_Icon as Icon, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { MCP_HTTP_API_PATH, type ServerView, type ToolProblem, type ToolView } from "../../contract.js";
import { currentOrigin, errorText, useConnect, useSnapshot } from "./data.js";
import { useApi } from "./rpc.js";
import { ServerDetail } from "./server-detail.js";
import { ServerFormDialog } from "./server-form.js";
import { estimateToolContext, formatEstimatedTokens } from "./token-estimate.js";
import { ToolTestDialog } from "./tool-test.js";
import { nextAction, plural, serverState, serverTarget, toolCountLabel } from "./server-status.js";

function OAuthCallback({ onDone }: { onDone(serverId?: string): void }) {
  const rpc = useApi();
  const [phase, setPhase] = useState<"working" | "done" | "failed">("working");
  const [message, setMessage] = useState("Finishing sign-in…");
  const [serverId, setServerId] = useState<string | null>(null);
  const { snapshot } = useSnapshot();
  const { run, pending, notice } = useConnect(rpc, () => undefined);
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
    // Strip the code from the URL at once so a reload never replays it.
    window.history.replaceState(null, "", window.location.pathname);

    void (async () => {
      const fail = (text: string) => { setPhase("failed"); setMessage(text); };
      try {
        const found = state ? await rpc.oauthResolve({ state }) : { id: null };
        if (found.id) setServerId(found.id);
        if (error) return fail(error === "access_denied" ? "The sign-in was cancelled." : `The provider refused the sign-in: ${error}`);
        if (!code) return fail("This sign-in link has no authorization code.");
        if (!found.id) return fail("This sign-in already finished or expired. Start it again from the server.");
        const result = await rpc.oauthComplete({ id: found.id, code, ...(currentOrigin() ? { origin: currentOrigin() } : {}) });
        if (result.error) return fail(result.error);
        setPhase("done");
        setMessage(`Connected · ${plural(result.tools, "tool")} ready for agents.`);
        setTimeout(() => onDone(found.id ?? undefined), 1200);
      } catch (caught) {
        fail(errorText(caught));
      }
    })();
  }, [rpc, onDone]);

  const server = snapshot?.servers.find((entry) => entry.id === serverId) ?? null;
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-4 rounded-lg border bg-card p-5 text-center">
        <div className={`mx-auto flex size-10 items-center justify-center rounded-full ${
          phase === "done" ? "bg-emerald-500/10 text-emerald-600" : phase === "failed" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground"}`}>
          <Icon name={phase === "done" ? "Check" : phase === "failed" ? "AlertTriangle" : "mcp-hub/mcp"} fallback="mcp-hub/mcp"
            className={`size-5 ${phase === "working" ? "motion-safe:animate-pulse" : ""}`} aria-hidden />
        </div>
        <div className="space-y-1">
          <h1 className="text-sm font-semibold">
            {server ? server.name : "MCP sign-in"}
          </h1>
          <p role={phase === "failed" ? "alert" : "status"}
            className={`text-sm ${phase === "failed" ? "text-destructive" : "text-muted-foreground"}`}>
            {notice?.text ?? message}
          </p>
        </div>
        <div className="flex justify-center gap-2">
          {phase === "failed" && server && (
            <Button size="sm" disabled={pending !== null} onClick={() => void run(server)}>
              {pending ? "Opening…" : "Try again"}
            </Button>
          )}
          <Button variant={phase === "failed" ? "outline" : "ghost"} size="sm" onClick={() => onDone(serverId ?? undefined)}>
            {phase === "done" ? "Continue" : "Back to servers"}
          </Button>
        </div>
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
  const [toggling, setToggling] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const onChanged = useCallback(() => void refresh(), [refresh]);
  const connect = useConnect(rpc, onChanged);
  const goToPanel = useCallback((serverId?: string) => navigate.toPluginPanel("mcp-hub", {
    replace: true,
    ...(serverId ? { subPath: `servers/${encodeURIComponent(serverId)}` } : {}),
  }), [navigate]);
  const addingFromMenu = subPath === "add";
  const serverRoute = subPath.startsWith("servers/") ? subPath.slice("servers/".length) : null;

  if (subPath.startsWith("oauth/callback")) {
    return <OAuthCallback onDone={goToPanel} />;
  }

  const servers = snapshot?.servers ?? [];
  const tools: ToolView[] = snapshot?.tools ?? [];
  const problems: ToolProblem[] = snapshot?.problems ?? [];
  const tokenEstimate = useMemo(() => estimateToolContext(servers, tools, problems), [servers, tools, problems]);
  const connected = servers.filter((server) => server.enabled && server.state === "ready").length;
  const hubEndpoint = `${currentOrigin() ?? "https://<bb-host>"}${MCP_HTTP_API_PATH}`;
  const term = query.trim().toLowerCase();
  const visible = servers.filter((server) =>
    !term || [server.name, serverTarget(server)].some((value) => value.toLowerCase().includes(term)));

  async function toggle(server: ServerView, enabled: boolean): Promise<void> {
    setToggling((ids) => [...ids, server.id]);
    connect.setNotice(null);
    try {
      await rpc.serverEnabled({ id: server.id, enabled });
    } catch (caught) {
      connect.setNotice({ text: `${server.name}: ${errorText(caught)}`, error: true });
    } finally {
      await refresh();
      setToggling((ids) => ids.filter((id) => id !== server.id));
    }
  }

  async function refreshAll(): Promise<void> {
    setRefreshing(true);
    connect.setNotice(null);
    try {
      const result = await rpc.refreshTools({ origin: currentOrigin() });
      connect.setNotice(result.failed
        ? { text: `${plural(result.failed, "server needs", "servers need")} attention.`, error: true }
        : { text: `Up to date · ${plural(result.tools, "tool")}.`, error: false });
    } catch (caught) {
      connect.setNotice({ text: errorText(caught), error: true });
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
      <main className="@container mx-auto w-full max-w-3xl space-y-4 px-3 py-4 sm:px-5">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold tracking-tight">MCP servers</h1>
            <p className="text-sm text-muted-foreground">
              {snapshot
                ? servers.length === 0
                  ? "Give agents tools from other apps and services."
                  : `${connected} of ${plural(servers.length, "server")} connected · ${plural(snapshot.offered, "tool")} available · ~${formatEstimatedTokens(tokenEstimate.totalTokens)} tool tokens${snapshot.truncated ? ` (${tokenEstimate.included} included)` : ""}`
                : "Loading…"}
            </p>
            {snapshot && tokenEstimate.offered > 0 && (
              <p className="text-[11px] text-muted-foreground">
                Estimate covers tool names, descriptions and schemas; actual usage varies by model.
              </p>
            )}
          </div>
          <div className="flex gap-2">
            {servers.length > 0 && (
              <Button type="button" size="sm" variant="outline" disabled={refreshing || connected === 0}
                onClick={() => void refreshAll()}>
                <Icon name="RefreshCw" className={`size-3.5 ${refreshing ? "motion-safe:animate-spin" : ""}`} aria-hidden />
                {refreshing ? "Refreshing…" : "Refresh"}
              </Button>
            )}
            <Button type="button" size="sm" onClick={addServer}>
              <Icon name="Plus" className="size-3.5" aria-hidden />
              Add server
            </Button>
          </div>
        </header>

        <details className="rounded-lg border bg-card">
          <summary className="cursor-pointer list-none px-4 py-3 [&::-webkit-details-marker]:hidden">
            <span className="text-sm font-medium">Use BB MCP Hub in other agents</span>
            <span className="mt-1 block text-sm text-muted-foreground">
              Point each provider at this one endpoint to use the same BB servers and switches.
            </span>
          </summary>
          <div className="space-y-3 border-t px-4 py-3 text-sm">
            <div>
              <p className="mb-1 text-xs font-medium text-muted-foreground">Streamable HTTP endpoint</p>
              <code className="block overflow-x-auto rounded-md bg-muted px-3 py-2 text-xs">{hubEndpoint}</code>
            </div>
            <p>
              Add a remote MCP server with the header <code>x-bb-plugin-token</code>. Get its value with{" "}
              <code>bb plugin token mcp-hub</code>. Calls use the Hub’s server and tool switches.
            </p>
            <p className="text-muted-foreground">
              Use HTTPS except for a loopback BB address. This endpoint does not rewrite provider configuration or
              disable other native MCP servers automatically.
            </p>
          </div>
        </details>

        <details className="rounded-lg border bg-card">
          <summary className="cursor-pointer list-none px-4 py-3 [&::-webkit-details-marker]:hidden">
            <span className="text-sm font-medium">Avoid duplicate MCP tools</span>
            <span className="mt-1 block text-sm text-muted-foreground">
              Providers can load their own MCP servers alongside BB tools. Expand for provider-specific controls.
            </span>
          </summary>
          <div className="space-y-3 border-t px-4 py-3 text-sm">
            <p className="text-muted-foreground">
              Agents are instructed to prefer a matching Hub tool and avoid making the same change through both tools.
              This does not unload provider MCP servers.
            </p>
            <ul className="space-y-2">
              <li>
                <strong>Claude Code:</strong> BB disables claude.ai account connectors by default. User and project
                servers can still load; <code>--strict-mcp-config</code> requires provider launch configuration. See{" "}
                <a className="underline underline-offset-2" href="https://code.claude.com/docs/en/mcp">Claude MCP docs</a>.
              </li>
              <li>
                <strong>Codex:</strong> set <code>features.apps = false</code> in <code>config.toml</code> to disable
                app integrations. Configured <code>mcp_servers</code> are separate. See{" "}
                <a className="underline underline-offset-2" href="https://developers.openai.com/codex/config-reference">Codex config</a>.
              </li>
              <li>
                <strong>Pi:</strong> run with <code>pi --no-mcp</code> to disable its MCP servers for that session. See{" "}
                <a className="underline underline-offset-2" href="https://docs.pi.dev/latest/mcp">Pi MCP docs</a>.
              </li>
              <li>
                <strong>Antigravity:</strong> disable configured servers individually with <code>agy mcp disable &lt;name&gt;</code>.
                See <a className="underline underline-offset-2" href="https://antigravity.google/docs/mcp/">Antigravity MCP docs</a>.
              </li>
            </ul>
            <p className="text-muted-foreground">
              These provider controls are not applied automatically by MCP Hub. Their settings stay intact outside BB.
            </p>
          </div>
        </details>

        <div aria-live="polite" className="empty:hidden">
          {connect.notice && (
            <div className={`flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${connect.notice.error
              ? "border-destructive/30 bg-destructive/5 text-destructive"
              : "bg-muted/40 text-foreground"}`}>
              <p className="min-w-0 flex-1 break-words">{connect.notice.text}</p>
              <button type="button" aria-label="Dismiss" className="shrink-0 text-muted-foreground hover:text-foreground"
                onClick={() => connect.setNotice(null)}>×</button>
            </div>
          )}
        </div>

        {missingServer && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2">
            <p role="status" className="text-sm text-muted-foreground">This server was removed.</p>
            <Button variant="ghost" size="sm" onClick={() => goToPanel()}>Back to servers</Button>
          </div>
        )}
        {snapshot?.truncated && (
          <p className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm text-amber-700 dark:text-amber-400">
            Agents get at most 256 tools per thread. Turn off tools you rarely use to make room.
          </p>
        )}
        {error && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/30 px-3 py-2">
            <p role="alert" className="min-w-0 flex-1 text-sm text-destructive">{error}</p>
            <Button variant="outline" size="sm" onClick={() => void refresh()}>Retry</Button>
          </div>
        )}

        {loading && !snapshot && (
          <div className="space-y-2" aria-hidden>
            {[0, 1, 2].map((key) => <div key={key} className="h-14 animate-pulse rounded-lg bg-muted/50" />)}
          </div>
        )}

        {snapshot && servers.length === 0 && (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
            <Icon name="mcp-hub/mcp" className="size-8 text-muted-foreground" aria-hidden />
            <div className="space-y-1">
              <h2 className="text-sm font-semibold">No servers yet</h2>
              <p className="max-w-xs text-sm text-muted-foreground">
                Add a remote MCP URL (sign-in is handled for you) or a local command.
              </p>
            </div>
            <Button size="sm" onClick={addServer}>Add your first server</Button>
          </div>
        )}

        {servers.length > 6 && (
          <Input aria-label="Search servers" placeholder="Search servers" value={query}
            onChange={(event) => setQuery(event.target.value)} />
        )}

        {servers.length > 0 && visible.length === 0 && (
          <p className="px-1 text-sm text-muted-foreground">No servers match “{query}”.</p>
        )}

        {visible.length > 0 && (
          <ul aria-label="MCP servers" className="divide-y overflow-hidden rounded-lg border bg-card">
            {visible.map((server) => (
              <ServerRow key={server.id} server={server}
                estimatedTokens={tokenEstimate.byServer.get(server.id) ?? 0}
                busy={toggling.includes(server.id) || connect.pending === server.id}
                connecting={connect.pending === server.id}
                onOpen={() => setOpenId(server.id)}
                onAction={() => void connect.run(server)}
                onToggle={(enabled) => void toggle(server, enabled)} />
            ))}
          </ul>
        )}
      </main>

      <ServerDetail
        key={openServer?.id ?? "closed"}
        server={openServer}
        tools={tools}
        problems={problems}
        includedToolNames={tokenEstimate.includedNames}
        onClose={() => {
          setOpenId(null);
          if (serverRoute) goToPanel();
        }}
        onEdit={() => {
          if (!openServer) return;
          setEditing(openServer);
          setFormOpen(true);
        }}
        onChanged={onChanged}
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
        onSaved={onChanged}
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

function ServerRow(props: {
  server: ServerView;
  estimatedTokens: number;
  busy: boolean;
  connecting: boolean;
  onOpen(): void;
  onAction(): void;
  onToggle(enabled: boolean): void;
}) {
  const { server } = props;
  const action = nextAction(server);
  const state = serverState(server);
  const count = toolCountLabel(server);
  return (
    <li className="flex items-center gap-2 pr-3 transition-colors hover:bg-muted/40">
      <button type="button"
        className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={props.onOpen} aria-label={`${server.name}, ${state.label}. Open details`}>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-background text-muted-foreground">
          <Icon name={server.transport === "stdio" ? "Terminal" : "mcp-hub/mcp"} fallback="mcp-hub/mcp" className="size-4" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className={`truncate text-sm font-medium ${server.enabled ? "" : "text-muted-foreground"}`}>{server.name}</span>
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className={`size-1.5 shrink-0 rounded-full ${state.dot}`} aria-hidden />
            <span className={`shrink-0 ${state.tone === "warn" ? state.text : ""}`}>{props.connecting ? "Connecting…" : state.label}</span>
            {count && server.enabled && <span className="shrink-0">· {count}</span>}
            {props.estimatedTokens > 0 && (
              <span className="shrink-0">· ~{formatEstimatedTokens(props.estimatedTokens)} tokens</span>
            )}
            <span className="hidden truncate @min-[480px]:inline">· {serverTarget(server)}</span>
          </span>
        </span>
      </button>
      {action && (
        <Button size="sm" variant={action.kind === "sign-in" ? "default" : "outline"} className="shrink-0"
          disabled={props.busy} onClick={props.onAction}>
          {props.connecting ? "Opening…" : action.label}
        </Button>
      )}
      <Switch checked={server.enabled} disabled={props.busy}
        onCheckedChange={props.onToggle}
        aria-label={`${server.enabled ? "Turn off" : "Turn on"} ${server.name}`} />
    </li>
  );
}
