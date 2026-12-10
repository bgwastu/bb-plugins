// One place that talks to the backend, so no component invents its own poll.
import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRealtimeConnectionState } from "@get-bb/plugin-sdk/app";
import { MCP_CHANGED, type Snapshot } from "../../contract.js";
import { useApi, type Api } from "./rpc.js";

/** The browser origin, which is where the OAuth redirect must land. */
export function currentOrigin(): string | undefined {
  if (typeof window === "undefined") return undefined;
  return window.location.origin.startsWith("http") ? window.location.origin : undefined;
}

export type ConnectOutcome =
  | { kind: "connected"; tools: number }
  /** The sign-in opened in another window (desktop app); the page updates when it finishes. */
  | { kind: "signing-in" }
  /** This tab is on its way to the provider. */
  | { kind: "redirecting" };

/**
 * Connect a server, turning it on first if it is off. One that needs a
 * sign-in sends the browser to the provider: in this tab on the web (the
 * callback comes back here), in the system browser from the desktop app,
 * whose callback lands on the web address and updates this page live.
 */
export async function connectServer(rpc: Api, id: string): Promise<ConnectOutcome> {
  const origin = currentOrigin();
  const result = await rpc.serverConnect({ id, ...(origin ? { origin } : {}) });
  if (result.authorizationUrl) {
    if (origin) {
      window.location.assign(result.authorizationUrl);
      return { kind: "redirecting" };
    }
    window.open(result.authorizationUrl, "_blank", "noopener");
    return { kind: "signing-in" };
  }
  if (result.error) throw new Error(result.error);
  return { kind: "connected", tools: result.tools };
}

export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(error);
}

/**
 * The plugin's state, refreshed by its own change signal.
 *
 * The signal is ephemeral and never replayed, so a reconnect has to refetch:
 * anything published while the socket was down was published to nobody.
 */
export function useSnapshot(): {
  snapshot: Snapshot | null;
  error: string | null;
  loading: boolean;
  refresh: () => Promise<void>;
} {
  const rpc = useApi();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const inFlight = useRef<Promise<void> | null>(null);
  const queued = useRef(false);

  const refresh = useCallback(() => {
    if (inFlight.current) {
      queued.current = true;
      return inFlight.current;
    }
    const task = (async () => {
      do {
        queued.current = false;
        try {
          setSnapshot(await rpc.snapshot({ origin: currentOrigin() }));
          setError(null);
        } catch (caught) {
          setError(errorText(caught));
        } finally {
          setLoading(false);
        }
      } while (queued.current);
      inFlight.current = null;
    })();
    inFlight.current = task;
    return task;
  }, [rpc]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useRealtime(MCP_CHANGED, () => {
    void refresh();
  });

  const connection = useRealtimeConnectionState();
  const previous = useRef(connection);
  useEffect(() => {
    if (previous.current !== "connected" && connection === "connected") void refresh();
    previous.current = connection;
  }, [connection, refresh]);

  // A server that is connecting finishes without publishing until it is done,
  // so this keeps the dots honest while the signal is quiet.
  useEffect(() => {
    const busy = snapshot?.servers.some((server) => server.refreshing || server.state === "connecting") ?? false;
    if (!busy) return;
    const timer = setInterval(() => void refresh(), 1500);
    return () => clearInterval(timer);
  }, [snapshot, refresh]);

  return { snapshot, error, loading, refresh };
}

/**
 * Connect or sign in, with the feedback the user needs while it happens:
 * which server is busy, and a sentence about the outcome.
 */
export function useConnect(rpc: Api, onChanged: () => void) {
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  const run = useCallback(async (server: { id: string; name: string }) => {
    setPending(server.id);
    setNotice(null);
    try {
      const outcome = await connectServer(rpc, server.id);
      if (outcome.kind === "redirecting") {
        setNotice({ text: `Opening ${server.name} sign-in…`, error: false });
        return; // the tab is leaving; keep the button busy
      }
      setNotice(outcome.kind === "signing-in"
        ? { text: `Finish signing in to ${server.name} in your browser. This page updates when you're done.`, error: false }
        : { text: `${server.name} connected · ${outcome.tools} ${outcome.tools === 1 ? "tool" : "tools"}.`, error: false });
      setPending(null);
    } catch (caught) {
      setNotice({ text: `${server.name}: ${errorText(caught)}`, error: true });
      setPending(null);
    } finally {
      onChanged();
    }
  }, [rpc, onChanged]);

  return { run, pending, notice, setNotice };
}
