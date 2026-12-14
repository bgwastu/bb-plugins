import React from "react";
import type { UsagiUsage } from "../lib/types";
import {
  describeSavedResets,
  formatPlanPeriod,
  formatShortDate,
} from "../lib/format";

export function UsageHighlights({
  usage,
  compact = false,
  inline = false,
}: {
  usage: UsagiUsage | null | undefined;
  compact?: boolean;
  inline?: boolean;
}) {
  const period = usage?.planPeriod;
  const resets = usage?.savedResets;
  if (!period && (!resets || resets.available <= 0)) return null;

  return (
    <div className={`${inline ? "" : "mt-1"} flex flex-nowrap items-center gap-1 ${compact ? "text-[9px]" : "text-[10px]"}`}>
      {period ? (
        <span
          className="rounded border border-border/70 bg-muted/40 px-1 py-0.5 text-muted-foreground"
          title={`Plan ${formatPlanPeriod(period).toLowerCase()}`}
        >
          {formatPlanPeriod(period)}
        </span>
      ) : null}
      {resets && resets.available > 0 ? (
        <span
          className="inline-flex items-center gap-1 rounded border border-border/70 bg-muted/40 px-1 py-0.5 text-muted-foreground"
          title={describeSavedResets(resets)}
          aria-label={describeSavedResets(resets)}
        >
          <span>{resets.available} reset{resets.available === 1 ? "" : "s"}</span>
          {resets.nextExpiresAt != null ? (
            <span>exp {formatShortDate(resets.nextExpiresAt)}</span>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}
