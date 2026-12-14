import React from "react";
import type { UsagiMeter } from "../lib/types";
import {
  clampPercent,
  remainingPercent,
  formatResetCountdown,
  formatMeterLabel,
  meterFillColor,
} from "../lib/format";

type MeterBarProps = {
  meter: UsagiMeter;
  /** Thinner bar and no reset line, for dense lists such as model breakdowns. */
  compact?: boolean;
};

function usedPercentOf(meter: UsagiMeter): number | null {
  const hasLimit = meter.limit != null && meter.limit > 0;
  if (meter.usedPercent != null) return clampPercent(meter.usedPercent);
  if (hasLimit && meter.remaining != null) return clampPercent(((meter.limit! - meter.remaining) / meter.limit!) * 100);
  if (hasLimit && meter.used != null) return clampPercent((meter.used / meter.limit!) * 100);
  return null;
}

function money(value: number, digits = 2): string {
  return `$${value.toFixed(digits)}`;
}

function valueTextOf(meter: UsagiMeter, remainingPct: number | null): string {
  const hasLimit = meter.limit != null && meter.limit > 0;
  if (hasLimit && meter.remaining != null) {
    return meter.unit === "USD"
      ? `${money(meter.remaining)} / ${money(meter.limit!)}`
      : `${meter.remaining.toLocaleString()} / ${meter.limit!.toLocaleString()}`;
  }
  if (meter.used != null) {
    return meter.unit === "USD" ? `${money(meter.used, 3)} used` : `${meter.used.toLocaleString()} ${meter.unit ?? "used"}`;
  }
  if (remainingPct != null) return `${Math.round(remainingPct)}% left`;
  return "";
}

export function MeterBar({ meter, compact = false }: MeterBarProps) {
  const label = formatMeterLabel(meter.label);
  const usedPct = usedPercentOf(meter);
  const remainingPct = usedPct != null ? remainingPercent(usedPct) : null;
  const colors = usedPct != null ? meterFillColor(usedPct) : null;
  const valueText = valueTextOf(meter, remainingPct);
  const reset = meter.resetsAt ? formatResetCountdown(meter.resetsAt) : null;
  const showReset = !compact && reset && reset !== "—";

  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs leading-tight">
        <span className={`truncate text-foreground/90 ${compact ? "text-[11px]" : "text-xs"}`} title={label}>{label}</span>
        <span className={`shrink-0 font-mono tabular-nums text-muted-foreground ${compact ? "text-[10px]" : "text-[11px]"}`}>{valueText}</span>
      </div>

      {remainingPct != null && colors ? (
        <div
          className={`${compact ? "h-1" : "h-1.5"} w-full overflow-hidden rounded-full bg-muted`}
          role="progressbar"
          aria-label={`${label} remaining`}
          aria-valuenow={Math.round(remainingPct)}
          aria-valuemin={0}
          aria-valuemax={100}
          title={`${label}: ${Math.round(usedPct!)}% used, ${Math.round(remainingPct)}% left`}
        >
          <div
            className={`h-full rounded-full transition-[width] duration-300 ease-out ${colors.bg}`}
            style={{ width: `${remainingPct}%` }}
          />
        </div>
      ) : null}

      {showReset || (!compact && usedPct != null) ? (
        <div className="flex items-center justify-between gap-2 text-[11px] leading-none text-muted-foreground">
          <span className="truncate">{showReset ? (reset === "resetting" ? "Resetting now" : `Resets in ${reset}`) : ""}</span>
          {usedPct != null ? (
            <span className={`shrink-0 tabular-nums ${usedPct >= 75 && colors ? colors.text : ""}`}>
              {Math.round(remainingPct!)}% left
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
