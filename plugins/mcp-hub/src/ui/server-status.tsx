import type { ServerView } from "../../contract.js";

export function serverState(server: ServerView) {
  if (!server.enabled) return { label: "Off", dot: "bg-muted-foreground/45", tone: "text-muted-foreground" };
  if (server.refreshing || server.state === "connecting") {
    return { label: "Refreshing…", dot: "bg-sky-500 motion-safe:animate-pulse", tone: "text-muted-foreground" };
  }
  if (server.state === "needs-auth") return { label: "Sign-in required", dot: "bg-amber-500", tone: "text-amber-700 dark:text-amber-400" };
  if (server.state === "failed") return { label: "Connection issue", dot: "bg-amber-500", tone: "text-amber-700 dark:text-amber-400" };
  if (server.state === "ready") return { label: "Connected", dot: "bg-emerald-500", tone: "text-emerald-700 dark:text-emerald-400" };
  return { label: "Not connected", dot: "bg-muted-foreground/45", tone: "text-muted-foreground" };
}

export function ServerStatus({ server }: { server: ServerView }) {
  const { label, dot, tone } = serverState(server);
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium ${tone}`}>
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
