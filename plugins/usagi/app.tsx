import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  definePluginApp,
  useRealtime,
  useRpc,
  useBbNavigate,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import type { UsagiBoardData, UsagiMeter } from "./lib/types";
import { clampPercent, formatResetCountdown, meterFillColor } from "./lib/format";
import { providerLabel, type UsagiProviderIcons } from "./lib/types";
import { AccountTile } from "./components/account-tile";
import { ProviderIcon, RabbitIcon } from "./components/provider-icons";
import { MeterBar } from "./components/meter-bar";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Icon } from "./components/ui/icon";
import { cn } from "./lib/utils";

/** Hook to fetch and maintain live Usagi board state */
function useUsagiBoard() {
  const rpc = useRpc<typeof rpcContract>();
  const [board, setBoard] = useState<UsagiBoardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [icons, setIcons] = useState<UsagiProviderIcons>({});

  const fetchUsage = useCallback(
    async (force = false) => {
      try {
        if (force) setRefreshing(true);
        const res = await rpc.call("usagi_get_usage", { force });
        if (res.ok && res.data) {
          setBoard(res.data);
          if (res.icons) setIcons(res.icons);
          setError(null);
        } else if (res.error) {
          setError(res.error);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [rpc],
  );

  useEffect(() => {
    fetchUsage(false);
  }, [fetchUsage]);

  useRealtime("usagi:updated", () => {
    fetchUsage(false);
  });

  return {
    board,
    icons,
    loading,
    refreshing,
    error,
    refetch: () => fetchUsage(true),
  };
}

/** Header Actions rendered directly in BB's native top title bar */
function UsagiHeaderActions() {
  const { refreshing, refetch } = useUsagiBoard();
  const { values: settingsValues } = useSettings();
  const endpoint = typeof settingsValues?.endpoint === "string" ? settingsValues.endpoint.trim() : "";
  let dashboardUrl = "";
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      parsed.pathname = parsed.pathname.replace(/\/api\/?$/, "") || "/";
      parsed.search = "";
      parsed.hash = "";
      dashboardUrl = parsed.toString();
    }
  } catch {}

  return (
    <div className="flex items-center gap-1.5">
      <Button
        variant="ghost"
        size="sm"
        onClick={refetch}
        disabled={refreshing}
        className="h-8 gap-1.5 px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground [&_svg]:size-3.5"
        aria-label="Refresh quotas"
      >
        <Icon
          name="RotateCcw"
          className={cn("size-3.5", refreshing && "animate-spin")}
        />
        <span className="hidden sm:inline">Refresh</span>
      </Button>

      {dashboardUrl ? (
        <Button
          variant="ghost"
          size="sm"
          asChild
          className="h-8 gap-1.5 px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground [&_svg]:size-3.5"
        >
          <a
            href={dashboardUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open Usagi Web Board"
          >
            <Icon name="ExternalLink" className="size-3.5" />
            <span className="hidden sm:inline">Web Board</span>
          </a>
        </Button>
      ) : null}
    </div>
  );
}

/** Dashboard Page for Nav Panel (no duplicate headers) */
function UsagiDashboardPage() {
  const { board, icons, loading, refreshing, error, refetch } = useUsagiBoard();
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedProvider, setSelectedProvider] = useState<string>("all");

  const accounts = useMemo(() => board?.accounts ?? [], [board]);

  // Provider list with account counts
  const providerCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of accounts) {
      const p = item.account.provider;
      map.set(p, (map.get(p) ?? 0) + 1);
    }
    return map;
  }, [accounts]);

  // Filtered accounts list
  const filteredAccounts = useMemo(() => {
    return accounts.filter((item) => {
      const p = item.account.provider;
      if (selectedProvider !== "all" && p !== selectedProvider) {
        return false;
      }
      const q = searchQuery.trim().toLowerCase();
      if (!q) return true;
      return (
        item.account.name.toLowerCase().includes(q) ||
        p.toLowerCase().includes(q) ||
        providerLabel(board?.providers, p).toLowerCase().includes(q)
      );
    });
  }, [accounts, selectedProvider, searchQuery]);

  const filtersActive = Boolean(searchQuery.trim() || selectedProvider !== "all");

  return (
    <div className="@container h-full min-h-0 flex-1 overflow-y-auto bg-background">
      <div className="mx-auto box-border w-full max-w-6xl space-y-2.5 px-3 pb-6 pt-2 md:px-4">
        {error ? (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/10 p-2.5 text-xs text-destructive">
            <Icon name="AlertTriangle" className="size-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}

        {accounts.length > 0 && (
          <div className="flex flex-col gap-2 @min-[520px]:flex-row @min-[520px]:items-center @min-[520px]:justify-between">
            <div role="group" aria-label="Filter by provider" className="-mx-1 flex min-w-0 items-center gap-1 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none] @min-[520px]:flex-wrap @min-[520px]:overflow-visible">
              <button
                type="button"
                onClick={() => setSelectedProvider("all")}
                aria-pressed={selectedProvider === "all"}
                className={`inline-flex shrink-0 items-center min-h-6 rounded-md px-1.5 text-[11px] font-medium transition-colors ${
                  selectedProvider === "all"
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                All ({accounts.length})
              </button>
              {Array.from(providerCounts.entries()).map(([prov, count]) => {
                const isSelected = selectedProvider === prov;
                return (
                  <button
                    key={prov}
                    type="button"
                    onClick={() => setSelectedProvider(prov)}
                    aria-pressed={isSelected}
                    className={`inline-flex shrink-0 items-center gap-1 min-h-6 rounded-md px-1.5 text-[11px] font-medium transition-colors ${
                      isSelected
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground"
                    }`}
                  >
                    <ProviderIcon provider={prov} size={12} svg={icons[prov]} />
                    <span>{providerLabel(board?.providers, prov)}</span>
                    <span className="font-mono text-[10px] opacity-70">({count})</span>
                  </button>
                );
              })}
            </div>

            <div className="relative w-full @min-[520px]:w-52 @min-[520px]:shrink-0">
              <Icon
                name="Search"
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                aria-label="Search accounts"
                placeholder="Search accounts"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-7 pl-8 pr-2.5 text-xs"
              />
            </div>
          </div>
        )}

        {/* Compact Accounts Grid */}
        {loading && !board ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] gap-2">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
              <div
                key={i}
                className="h-24 rounded-lg border border-border/60 bg-card p-2.5 animate-pulse"
              >
                <div className="flex items-center gap-2">
                  <div className="size-6 rounded bg-muted" />
                  <div className="flex-1 space-y-1">
                    <div className="h-2.5 w-16 rounded bg-muted" />
                    <div className="h-2 w-24 rounded bg-muted/60" />
                  </div>
                </div>
                <div className="mt-3 space-y-1.5">
                  <div className="h-1.5 w-full rounded bg-muted/70" />
                  <div className="h-1.5 w-3/4 rounded bg-muted/50" />
                </div>
              </div>
            ))}
          </div>
        ) : filteredAccounts.length === 0 ? (
          <div className="space-y-2 rounded-lg border border-dashed border-border p-8 text-center">
            <p className="text-xs text-muted-foreground">
              {accounts.length && filtersActive
                ? "No accounts match these filters."
                : error
                  ? "Usage could not be loaded. Check the endpoint in the plugin settings."
                  : "Usagi has no accounts to show yet."}
            </p>
            {accounts.length > 0 && filtersActive && (
              <Button variant="outline" size="sm" onClick={() => { setSearchQuery(""); setSelectedProvider("all"); }}>
                Clear filters
              </Button>
            )}
            {error && !board ? (
              <Button variant="outline" size="sm" onClick={refetch} disabled={refreshing}>
                {refreshing ? "Trying…" : "Try again"}
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] gap-2">
            {filteredAccounts.map((item) => (
              <AccountTile
                key={item.account.id}
                item={item}
                providers={board?.providers}
                icons={icons}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}


/** One account in the homepage strip: every meter on one dense line each. */
function MiniTile({ item, providers, icons }: {
  item: UsagiBoardData["accounts"][number];
  providers: UsagiBoardData["providers"];
  icons: UsagiProviderIcons;
}) {
  const { account, usage } = item;
  const meters = usage?.meters ?? [];
  const failed = usage?.status === "error" || account.authStatus === "reauth_required";
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-md border border-border/70 bg-background/40 px-1.5 py-1">
      <div className="flex min-w-0 items-center gap-1">
        <ProviderIcon provider={account.provider} size={12} svg={icons[account.provider]} />
        <span className="shrink-0 text-[11px] font-semibold text-foreground">{providerLabel(providers, account.provider)}</span>
        <span className="min-w-0 truncate text-[10px] text-muted-foreground" title={account.name}>{account.name}</span>
        {usage?.plan ? <span className="ml-auto shrink-0 text-[8px] uppercase text-muted-foreground">{usage.plan}</span> : null}
      </div>
      {failed ? (
        <p className="line-clamp-2 text-[10px] leading-snug text-rose-500" title={usage?.error}>
          {usage?.error || "Sign in again"}
        </p>
      ) : meters.length === 0 ? (
        <p className="text-[10px] text-muted-foreground">No usage reported</p>
      ) : (
        meters.map((meter) => <MiniMeter key={meter.id} meter={meter} />)
      )}
    </div>
  );
}

function MiniMeter({ meter }: { meter: UsagiMeter }) {
  const hasLimit = meter.limit != null && meter.limit > 0;
  const used = meter.usedPercent != null ? clampPercent(meter.usedPercent)
    : hasLimit && meter.remaining != null ? clampPercent(((meter.limit! - meter.remaining) / meter.limit!) * 100)
      : hasLimit && meter.used != null ? clampPercent((meter.used / meter.limit!) * 100) : null;
  const left = used != null ? 100 - used : null;
  const reset = meter.resetsAt ? formatResetCountdown(meter.resetsAt) : null;
  const value = left != null
    ? `${Math.round(left)}%`
    : meter.used != null
      ? meter.unit === "USD" ? `$${meter.used.toFixed(2)}` : `${meter.used.toLocaleString()}`
      : "\u2014";
  const colors = used != null ? meterFillColor(used) : null;
  const hasReset = reset != null && reset !== "\u2014";
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_2.5rem_auto] items-center gap-1 text-[10px] leading-tight"
      title={`${meter.label}${left != null ? `: ${Math.round(left)}% left` : ""}${hasReset ? `, resets in ${reset}` : ""}`}>
      <span className="truncate text-foreground/85">{meter.label}</span>
      <span className="h-0.5 overflow-hidden rounded-full bg-muted">
        {left != null && colors ? <span className={`block h-full rounded-full ${colors.bg}`} style={{ width: `${left}%` }} /> : null}
      </span>
      <span className="whitespace-nowrap text-right font-mono tabular-nums text-muted-foreground">
        {value}{hasReset ? <span className="text-muted-foreground/70"> {reset}</span> : null}
      </span>
    </div>
  );
}

/** Homepage Section: every account with its full meters. */
function UsagiHomepageSection() {
  const { board, icons, loading, refreshing, error, refetch } = useUsagiBoard();
  const { values: settingsValues } = useSettings();
  const navigate = useBbNavigate();
  const accounts = board?.accounts ?? [];

  if (settingsValues?.showHomepageCard === false) return null;

  return (
    <section aria-label="Usagi" className="@container rounded-lg border border-border bg-card p-2.5 shadow-2xs sm:p-3">
      <header className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <RabbitIcon size={14} className="shrink-0 text-primary" />
          <h2 className="truncate text-xs font-semibold text-foreground">Usagi</h2>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="icon" className="size-7 [&_svg]:size-3" onClick={refetch}
            disabled={refreshing} aria-label="Refresh usage">
            <Icon name="RotateCcw" className={cn("size-3", refreshing && "animate-spin")} />
          </Button>
          <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" onClick={() => navigate.toPluginPanel("usage")}>
            View all
          </Button>
        </div>
      </header>

      {loading && !board ? (
        <div className="mt-1.5 grid grid-flow-col grid-rows-1 auto-cols-[minmax(11rem,1fr)] gap-1.5 overflow-hidden" aria-hidden>
          {[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="h-10 animate-pulse rounded-md bg-muted/50" />)}
        </div>
      ) : accounts.length === 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {error ? "Usage could not be loaded. Check the Usagi plugin settings." : "No accounts reporting yet."}
        </p>
      ) : (
        // A single compact row keeps the homepage section short; scroll sideways
        // to reach accounts that do not fit in the available width.
        <div className="mt-1.5 grid grid-flow-col grid-rows-1 auto-cols-[minmax(11rem,1fr)] gap-1.5 overflow-x-auto pb-1 [scrollbar-width:thin]">
          {accounts.map((item) => (
            <MiniTile key={item.account.id} item={item} providers={board?.providers} icons={icons} />
          ))}
        </div>
      )}
    </section>
  );
}

/** Thread Right Panel View */
function UsagiThreadPanel() {
  const { board, icons, loading, refreshing, error, refetch } = useUsagiBoard();
  const [filter, setFilter] = useState("");
  const accounts = board?.accounts ?? [];

  const filtered = accounts.filter(
    (a) =>
      !filter ||
      a.account.name.toLowerCase().includes(filter.toLowerCase()) ||
      a.account.provider.toLowerCase().includes(filter.toLowerCase()),
  );

  return (
    <div className="flex h-full flex-col overflow-y-auto p-2 space-y-2">
      <div className="flex items-center justify-between gap-2 border-b border-border pb-1.5">
        <div className="flex items-center gap-1.5">
          <RabbitIcon size={15} className="text-primary" />
          <span className="text-xs font-semibold text-foreground">AI Quota Status</span>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={refetch}
          disabled={refreshing}
          className="size-7 shrink-0 [&_svg]:size-3"
          aria-label="Refresh quotas"
        >
          <Icon
            name="RotateCcw"
            className={cn("size-3", refreshing && "animate-spin")}
          />
        </Button>
      </div>

      <div className="relative">
        <Icon
          name="Search"
          className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          placeholder="Filter..."
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="h-7 pl-8 pr-2 text-xs"
        />
      </div>

      {loading && !board && <p role="status" className="text-xs text-muted-foreground">Loading quotas…</p>}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {board && filtered.length === 0 && (
        <p className="text-xs text-muted-foreground">{filter ? "No accounts match." : "No accounts reporting yet."}</p>
      )}

      <div className="space-y-2 overflow-y-auto">
        {filtered.map((item) => (
          <AccountTile
            key={item.account.id}
            item={item}
            providers={board?.providers}
            icons={icons}
            compact
          />
        ))}
      </div>
    </div>
  );
}

/** Plugin Settings Section */
function UsagiSettingsSection() {
  const { board, loading, refreshing, error, refetch } = useUsagiBoard();
  return (
    <div className="space-y-2.5 rounded-lg border border-border p-3 text-xs text-muted-foreground">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h4 className="font-semibold text-foreground">Usagi Service Status</h4>
          <p role="status" className={cn("break-words text-xs", error && "text-destructive")}>
            {error
              ? `Unable to reach Usagi: ${error}`
              : board
                ? `Connected · ${board.accounts.length} accounts reporting live`
                : loading
                  ? "Connecting..."
                  : "Not connected yet"}
          </p>
        </div>
        <Button variant="outline" size="sm" className="shrink-0" onClick={refetch} disabled={refreshing}>
          {refreshing ? "Testing…" : "Test Connection"}
        </Button>
      </div>
    </div>
  );
}

// Plugin Frontend Registration
export default definePluginApp((app) => {
  // Main Nav Panel
  app.slots.navPanel({
    id: "usagi-nav",
    title: "Usagi",
    icon: "Rabbit",
    path: "usage",
    component: UsagiDashboardPage,
    headerContent: UsagiHeaderActions,
  });

  // Homepage widget. The host always renders the section title above the
  // component and rejects empty strings, so use a zero-width space to keep it
  // invisible; the card itself draws its own header.
  app.slots.homepageSection({
    id: "usagi-homepage",
    title: "\u200b",
    component: UsagiHomepageSection,
  });

  // Thread panel action (accessible inside existing threads)
  app.slots.threadPanelAction({
    id: "usagi-quota-panel",
    title: "Usagi",
    icon: "Rabbit",
    component: UsagiThreadPanel,
    run: ({ openPanel }) => {
      openPanel({ title: "Usagi" });
    },
  });

  // Root New Thread panel action
  app.slots.experimental_newThreadPanelAction({
    id: "usagi-new-thread-quota",
    title: "Usagi",
    icon: "Rabbit",
    component: UsagiThreadPanel,
    run: ({ openPanel }) => {
      openPanel({ title: "Usagi" });
    },
  });

  // Settings Section on plugin detail page
  app.slots.settingsSection({
    id: "usagi-settings",
    title: "Usagi Connection",
    description: "Verify connection to the Usagi usage endpoint.",
    component: UsagiSettingsSection,
  });
});
