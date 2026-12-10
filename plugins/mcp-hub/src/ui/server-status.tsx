import type { ServerView } from "../../contract.js";

export type Tone = "ok" | "warn" | "busy" | "off";

/** What a server is doing, in words a person would use. */
export function serverState(server: ServerView): { label: string; tone: Tone; dot: string; text: string } {
  const tone: Tone = !server.enabled
    ? "off"
    : server.refreshing || server.state === "connecting"
      ? "busy"
      : server.state === "ready"
        ? "ok"
        : server.state === "needs-auth" || server.state === "failed"
          ? "warn"
          : "off";
  const label = !server.enabled
    ? "Off"
    : tone === "busy"
      ? "Connecting…"
      : server.state === "needs-auth"
        ? "Sign-in needed"
        : server.state === "failed"
          ? "Can't connect"
          : server.state === "ready"
            ? "Connected"
            : "Not connected";
  const dot = {
    ok: "bg-emerald-500",
    warn: "bg-amber-500",
    busy: "bg-sky-500 motion-safe:animate-pulse",
    off: "bg-muted-foreground/40",
  }[tone];
  const text = {
    ok: "text-emerald-700 dark:text-emerald-400",
    warn: "text-amber-700 dark:text-amber-400",
    busy: "text-muted-foreground",
    off: "text-muted-foreground",
  }[tone];
  return { label, tone, dot, text };
}

/**
 * The one thing to do next, or null when nothing is needed. Lists and the
 * detail view share it, so a server never offers different fixes in two places.
 */
export function nextAction(server: ServerView): { label: string; kind: "sign-in" | "retry" | "connect" } | null {
  if (server.refreshing || server.state === "connecting") return null;
  if (server.state === "needs-auth" || (!server.enabled && server.auth === "oauth" && server.lastSeenAt === null)) {
    return { label: "Sign in", kind: "sign-in" };
  }
  if (!server.enabled) return null;
  if (server.state === "failed") return { label: "Retry", kind: "retry" };
  if (server.state !== "ready") return { label: "Connect", kind: "connect" };
  return null;
}

export function ServerStatus({ server }: { server: ServerView }) {
  const { label, dot, text } = serverState(server);
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium ${text}`}>
      <span className={`size-1.5 shrink-0 rounded-full ${dot}`} aria-hidden />
      {label}
    </span>
  );
}

export function serverTarget(server: ServerView): string {
  if (server.transport === "stdio") return server.command?.split(/[\\/]/).at(-1) || "Local command";
  if (!server.url) return "";
  try {
    return new URL(server.url).host;
  } catch {
    return "Invalid endpoint";
  }
}

export function toolCountLabel(server: ServerView): string | null {
  if (server.toolCount === null) return null;
  const n = server.toolCount;
  return `${n} ${n === 1 ? "tool" : "tools"}`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
