import React, { useState } from "react";
import type {
  UsagiAccountItem,
  UsagiBoardData,
  UsagiMeter,
  UsagiProviderIcons,
} from "../lib/types";
import { providerLabel } from "../lib/types";
import { ProviderIcon } from "./provider-icons";
import { MeterBar } from "./meter-bar";
import { Icon } from "./ui/icon";
import { UsageHighlights } from "./usage-highlights";

type AccountTileProps = {
  item: UsagiAccountItem;
  /** Provider catalog from the API; falls back to the built-in names. */
  providers?: UsagiBoardData["providers"];
  /** SVG markup per provider id, fetched from the API's `iconPath`. */
  icons?: UsagiProviderIcons;
  compact?: boolean;
};

export function AccountTile({ item, providers, icons, compact = false }: AccountTileProps) {
  const { account, usage } = item;
  const label = providerLabel(providers, account.provider);

  const [expandedDetails, setExpandedDetails] = useState(false);

  const meters = usage?.meters ?? [];
  const detailMeters = usage?.detailMeters ?? [];
  const hasDetails = detailMeters.length > 0;

  return (
    <div
      className={`group flex min-w-0 flex-col justify-between border border-border/70 bg-background/40 text-card-foreground transition-colors hover:border-border ${
        compact ? "rounded-md p-2" : "rounded-lg p-2.5"
      }`}
    >
      <div>
        {/* Compact Header */}
        <div className="flex items-center justify-between gap-2">
          <div className={`flex min-w-0 items-center ${compact ? "gap-1.5" : "gap-2"}`}>
            <div
              className={`flex shrink-0 items-center justify-center rounded-md border border-border/60 bg-muted/40 text-foreground transition-colors group-hover:bg-muted ${
                compact ? "size-5" : "size-6"
              }`}
            >
              <ProviderIcon
                provider={account.provider}
                size={compact ? 12 : 14}
                svg={icons?.[account.provider]}
              />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className={`truncate font-semibold tracking-tight text-foreground ${compact ? "text-xs" : "text-[13px]"}`}>
                  {label}
                </span>
                {usage?.plan ? (
                  <span className="inline-flex shrink-0 items-center rounded border border-border/80 bg-muted/60 px-1 text-[9px] font-medium tracking-wide text-muted-foreground uppercase">
                    {usage.plan}
                  </span>
                ) : null}
              </div>
              <p className={`truncate leading-tight text-muted-foreground ${compact ? "text-[10px]" : "text-[11px]"}`} title={account.name}>
                {account.name}
              </p>
            </div>
          </div>

          {account.authStatus === "reauth_required" ? (
            <span className="inline-flex shrink-0 items-center rounded border border-rose-500/20 bg-rose-500/10 px-1 text-[9px] font-medium text-rose-500">
              Reauth
            </span>
          ) : null}
        </div>

        <UsageHighlights usage={usage} compact={compact} />

        {/* Status / Error */}
        {usage?.status === "error" ? (
          <div className="mt-1.5 rounded border border-rose-500/20 bg-rose-500/10 p-1.5 text-[10px] text-rose-500">
            {usage.error || "Failed to fetch usage"}
          </div>
        ) : null}

        {/* Compact Meters List */}
        {meters.length > 0 ? (
          <div className={`flex flex-col ${compact ? "mt-2 gap-2" : "mt-2.5 gap-2"}`}>
            {meters.map((meter) => (
              <MeterBar key={meter.id} meter={meter} compact={compact} />
            ))}
          </div>
        ) : !usage ? (
          <div className="mt-1.5 text-[10px] text-muted-foreground">No usage reported</div>
        ) : null}

        {/* Expandable Model Breakdown */}
        {hasDetails && !compact ? (
          <div className="mt-2 border-t border-border/50 pt-1.5">
            <button
              type="button"
              onClick={() => setExpandedDetails(!expandedDetails)}
              className="flex w-full items-center justify-between py-0.5 text-[10.5px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              <span>{expandedDetails ? "Hide breakdown" : `${detailMeters.length} models`}</span>
              <Icon
                name={expandedDetails ? "ArrowDown" : "ArrowRight"}
                className="size-3 text-muted-foreground"
              />
            </button>

            {expandedDetails ? (
              <div className="mt-1.5 max-h-48 space-y-1.5 overflow-y-auto pr-1">
                {detailMeters.map((m) => (
                  <MeterBar key={m.id} meter={m} compact />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
