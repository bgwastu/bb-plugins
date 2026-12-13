// What is stored for a server, and the ways to change it without opening the
// whole edit form: see or copy a token, replace or remove it, sign out of an
// OAuth grant. Values are fetched when this view opens and stay masked until
// someone asks to see them.
import { useCallback, useEffect, useState } from "react";
import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MCP_HTTP_API_PATH, type Credentials, type ServerView } from "../../contract.js";
import { currentOrigin, errorText, useConnect } from "./data.js";
import { useApi } from "./rpc.js";
import { serverTarget } from "./server-status.js";

function mask(value: string): string {
  // The last four characters tell two tokens apart without giving one away;
  // a short value keeps all of its characters hidden.
  const tail = value.length >= 16 ? value.slice(-4) : "";
  return "•".repeat(10) + tail;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function useCopied(): [boolean, (text: string) => Promise<boolean>] {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = useCallback(async (text: string) => {
    const ok = await copyText(text);
    setCopied(ok);
    return ok;
  }, []);
  return [copied, copy];
}

/** One stored value: masked until asked, copyable without being shown. */
export function SecretValue({ value, label }: { value: string; label: string }) {
  const [shown, setShown] = useState(false);
  const [copied, copy] = useCopied();
  return (
    <div className="flex min-w-0 items-center gap-1">
      <code
        className={`min-w-0 flex-1 rounded-md bg-muted px-2 py-1 font-mono text-xs ${shown ? "select-all break-all" : "truncate"}`}
        aria-label={shown ? `${label}: ${value}` : `${label}, hidden`}
      >
        {shown ? value : mask(value)}
      </code>
      <Button type="button" size="sm" variant="ghost" className="h-7 shrink-0 px-2 text-xs text-muted-foreground"
        aria-pressed={shown} aria-label={`${shown ? "Hide" : "Show"} ${label}`} onClick={() => setShown(!shown)}>
        {shown ? "Hide" : "Show"}
      </Button>
      <Button type="button" size="icon" variant="ghost" className="size-7 shrink-0 text-muted-foreground"
        aria-label={copied ? `${label} copied` : `Copy ${label}`}
        // A browser that refuses the clipboard still lets the value be selected by hand.
        onClick={() => void copy(value).then((ok) => { if (!ok) setShown(true); })}>
        <Icon name={copied ? "Check" : "Copy"} className="size-3.5" aria-hidden />
      </Button>
    </div>
  );
}

function Field(props: { label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted-foreground">{props.label}</p>
      {props.children}
      {props.hint ? <p className="text-[11px] text-muted-foreground">{props.hint}</p> : null}
    </div>
  );
}

function Pairs({ values, empty, kind }: { values: Record<string, string>; empty: string; kind: string }) {
  const entries = Object.entries(values);
  if (entries.length === 0) return <p className="text-xs text-muted-foreground">{empty}</p>;
  return (
    <div className="space-y-1.5">
      {entries.map(([name, value]) => (
        <div key={name} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] items-center gap-2">
          <span className="truncate font-mono text-xs" title={name}>{name}</span>
          <SecretValue value={value} label={`${kind} ${name}`} />
        </div>
      ))}
    </div>
  );
}

function expiry(at: number): string {
  const minutes = Math.round((at - Date.now()) / 60_000);
  if (minutes <= 0) return "expired";
  if (minutes < 60) return `expires in ${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `expires in ${hours}h`;
  return `expires in ${Math.round(hours / 24)}d`;
}

export function ServerCredentials(props: { server: ServerView; onEdit(): void; onChanged(): void }) {
  const { server } = props;
  const rpc = useApi();
  const connect = useConnect(rpc, props.onChanged);
  const [credentials, setCredentials] = useState<Credentials | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [draft, setDraft] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setCredentials(await rpc.serverCredentials({ id: server.id }));
    } catch (caught) {
      setLoadError(errorText(caught));
    }
  }, [rpc, server.id]);

  // What is stored changes underneath this view: a sign-in finishing in
  // another tab, a token refresh, a save from the edit form.
  useEffect(() => {
    void load();
  }, [load, server.auth, server.hasBearer, server.hasHeaders, server.hasEnv, server.hasOAuthTokens, server.lastSeenAt]);

  async function act(run: () => Promise<{ text: string; error: boolean } | null>): Promise<void> {
    setBusy(true);
    setNotice(null);
    try {
      setNotice(await run());
    } catch (caught) {
      setNotice({ text: errorText(caught), error: true });
    } finally {
      setBusy(false);
      props.onChanged();
      void load();
    }
  }

  function signOut(): Promise<void> {
    if (!window.confirm(`Sign out of ${server.name}? Agents lose its tools until someone signs in again.`)) {
      return Promise.resolve();
    }
    return act(async () => {
      await rpc.serverSignOut({ id: server.id });
      return { text: `Signed out of ${server.name}.`, error: false };
    });
  }

  function switchAccount(): Promise<void> {
    return act(async () => {
      await rpc.serverSignOut({ id: server.id });
      await connect.run(server);
      return null;
    });
  }

  function saveBearer(bearer: string): Promise<void> {
    return act(async () => {
      const result = await rpc.serverSetBearer({ id: server.id, bearer, origin: currentOrigin() });
      setDraft(null);
      if (result.error) return { text: `Saved, but ${server.name} did not connect: ${result.error}`, error: true };
      if (bearer.trim() === "") return { text: "Token removed.", error: false };
      return { text: `Token saved. ${server.name} connected with ${result.tools} ${result.tools === 1 ? "tool" : "tools"}.`, error: false };
    });
  }

  const shownNotice = notice ?? connect.notice;
  const working = busy || connect.pending !== null;

  let body: React.ReactNode;
  if (!credentials) {
    body = loadError
      ? <p role="alert" className="text-sm text-destructive">{loadError}</p>
      : <p className="text-xs text-muted-foreground">Loading…</p>;
  } else if (server.auth === "oauth") {
    const grant = credentials.oauth;
    const signedIn = Boolean(grant?.accessToken);
    const meta = [
      grant?.expiresAt ? expiry(grant.expiresAt) : null,
      grant?.hasRefreshToken ? "renews automatically" : signedIn ? "no refresh token" : null,
      grant?.scope ? `scope ${grant.scope}` : null,
    ].filter(Boolean).join(" · ");
    body = (
      <div className="space-y-3">
        <Field label="Access token" hint={meta || undefined}>
          {grant?.accessToken
            ? <SecretValue value={grant.accessToken} label="access token" />
            : <p className="text-xs text-muted-foreground">Not signed in to {serverTarget(server)}.</p>}
        </Field>
        {grant?.clientId ? (
          <Field label={server.oauthClientId ? "Client ID" : "Client ID (registered automatically)"}>
            <code className="block truncate rounded-md bg-muted px-2 py-1 font-mono text-xs">{grant.clientId}</code>
          </Field>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {signedIn ? (
            <>
              <Button size="sm" variant="outline" disabled={working} onClick={() => void switchAccount()}>
                Switch account
              </Button>
              <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={working}
                onClick={() => void signOut()}>
                Sign out
              </Button>
            </>
          ) : (
            <Button size="sm" disabled={working} onClick={() => void act(async () => { await connect.run(server); return null; })}>
              {connect.pending ? "Opening…" : "Sign in"}
            </Button>
          )}
        </div>
        <p className="text-[11px] text-muted-foreground">
          Signing out forgets the grant stored in BB. To revoke it at {serverTarget(server)} too, remove BB MCP Hub from
          your connected apps there.
        </p>
      </div>
    );
  } else if (server.auth === "bearer") {
    body = (
      <div className="space-y-3">
        <Field label="Bearer token" hint="Sent as an Authorization: Bearer header.">
          {draft !== null ? (
            <form className="flex items-center gap-1.5"
              onSubmit={(event) => { event.preventDefault(); if (draft.trim()) void saveBearer(draft); }}>
              <Input autoFocus type="password" value={draft} placeholder="Paste the new token" aria-label="New bearer token"
                className="h-8 font-mono text-xs" onChange={(event) => setDraft(event.target.value)} />
              <Button type="submit" size="sm" disabled={working || draft.trim() === ""}>
                {busy ? "Saving…" : "Save"}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={working} onClick={() => setDraft(null)}>
                Cancel
              </Button>
            </form>
          ) : credentials.bearer ? (
            <SecretValue value={credentials.bearer} label="bearer token" />
          ) : (
            <p className="text-xs text-muted-foreground">No token stored.</p>
          )}
        </Field>
        {draft === null ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={working} onClick={() => setDraft("")}>
              {credentials.bearer ? "Change token" : "Add token"}
            </Button>
            {credentials.bearer ? (
              <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={working}
                onClick={() => {
                  if (!window.confirm(`Remove the token for ${server.name}? It stops connecting until you add one.`)) return;
                  void saveBearer("");
                }}>
                Remove token
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  } else if (server.auth === "headers") {
    body = (
      <div className="space-y-3">
        <Field label="Headers">
          <Pairs values={credentials.headers} empty="No headers stored." kind="header" />
        </Field>
        <Button size="sm" variant="outline" onClick={props.onEdit}>Edit headers</Button>
      </div>
    );
  } else if (server.transport === "stdio") {
    body = (
      <div className="space-y-3">
        <Field label="Environment variables">
          <Pairs values={credentials.env} empty="No variables stored." kind="variable" />
        </Field>
        <Button size="sm" variant="outline" onClick={props.onEdit}>Edit variables</Button>
      </div>
    );
  } else {
    body = (
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">{server.name} is reached without credentials.</p>
        <Button size="sm" variant="outline" onClick={props.onEdit}>Change authentication</Button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {body}
      {shownNotice ? (
        <p role={shownNotice.error ? "alert" : "status"}
          className={`text-xs ${shownNotice.error ? "text-destructive" : "text-muted-foreground"}`}>
          {shownNotice.text}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The Hub endpoint and its `x-bb-plugin-token`, fetched when the section is
 * opened. Rotating issues a new token and breaks every client using the old one.
 */
export function HubAccess() {
  const rpc = useApi();
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rotated, setRotated] = useState(false);
  const [copied, copy] = useCopied();
  const endpoint = `${currentOrigin() ?? "https://<bb-host>"}${MCP_HTTP_API_PATH}`;

  const fetchToken = useCallback(async (rotate: boolean) => {
    setBusy(true);
    setError(null);
    try {
      setToken((await rpc.hubToken({ rotate })).token);
      setRotated(rotate);
    } catch (caught) {
      setError(`${errorText(caught)} Run \`bb plugin token mcp-hub\` instead.`);
    } finally {
      setBusy(false);
    }
  }, [rpc]);

  useEffect(() => {
    void fetchToken(false);
  }, [fetchToken]);

  const config = token
    ? JSON.stringify({ mcpServers: { "bb-mcp-hub": { type: "http", url: endpoint, headers: { "x-bb-plugin-token": token } } } }, null, 2)
    : null;

  return (
    <div className="space-y-3">
      <Field label="Streamable HTTP endpoint">
        <code className="block overflow-x-auto rounded-md bg-muted px-2 py-1 font-mono text-xs">{endpoint}</code>
      </Field>
      <Field label="x-bb-plugin-token header"
        hint={rotated ? "New token issued. Clients using the old one now get 401 until you update them." : undefined}>
        {token ? <SecretValue value={token} label="Hub token" />
          : error ? <p role="alert" className="text-xs text-destructive">{error}</p>
            : <p className="text-xs text-muted-foreground">Loading…</p>}
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={!config} onClick={() => { if (config) void copy(config); }}>
          <Icon name={copied ? "Check" : "Copy"} className="size-3.5" aria-hidden />
          {copied ? "Copied" : "Copy client config"}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy}
          onClick={() => {
            if (!window.confirm("Rotate the Hub token? Every client using the current token stops working until you give it the new one.")) return;
            void fetchToken(true);
          }}>
          <Icon name="RotateCcw" className="size-3.5" aria-hidden />
          {busy && token ? "Rotating…" : "Rotate token"}
        </Button>
      </div>
    </div>
  );
}
