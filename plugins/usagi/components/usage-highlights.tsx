import React from "react";
import type { UsagiUsage } from "../lib/types";
import {
  describeSavedResets,
  formatPlanPeriod,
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

  const itemClass = inline
    ? "text-muted-foreground"
    : "rounded border border-border/70 bg-muted/40 px-1 py-0.5 text-muted-foreground";

  return (
    <div className={`${inline ? "" : "mt-1"} flex flex-nowrap items-center gap-2 ${compact ? "text-[9px] leading-3" : "text-[10px]"}`}>
      {period ? (
        <span className={itemClass} title={`Plan ${formatPlanPeriod(period).toLowerCase()}`}>
          {formatPlanPeriod(period)}
        </span>
      ) : null}
      {resets && resets.available > 0 ? (
        <span
          className={itemClass}
          title={describeSavedResets(resets)}
          aria-label={describeSavedResets(resets)}
        >
          {describeSavedResets(resets)}
        </span>
      ) : null}
    </div>
  );
}
