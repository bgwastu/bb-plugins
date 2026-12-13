// Secret Guard composer watcher.
//
// An invisible composer banner watches the draft and swaps secrets for
// spoiler pills:
// - `||value||` is hidden at once, like a Discord or Reddit spoiler;
// - anything gitleaks recognizes is hidden after a short pause.
// The value goes to the server (stored encrypted); the draft keeps only the pill.
// A content script styles these pills as spoilers everywhere in the app.
import { useEffect, useRef } from "react";
import { definePluginApp, useComposer, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import { PLUGIN_ID, PROVIDER_ID, findRawSecret } from "./shared";

const SCAN_DELAY_MS = 500;
/** Skip gitleaks unless the draft has a token-like run of 16+ characters. */
const TOKEN_LIKE_RE = /[A-Za-z0-9_\-+/=.]{16,}/;

type Composer = ReturnType<typeof useComposer>;

/** Swap the first occurrence of `raw` in the draft for a pill. */
function insertPill(composer: Composer, raw: string, id: string, label: string): boolean {
  let done = false;
  composer.replace((current) => {
    const from = current.text.indexOf(raw);
    if (from < 0) return current;
    const to = from + raw.length;
    const delta = label.length - raw.length;
    const kept = current.mentions
      .filter((m) => m.to <= from || m.from >= to)
      .map((m) => (m.from >= to ? { ...m, from: m.from + delta, to: m.to + delta } : m));
    done = true;
    return {
      text: current.text.slice(0, from) + label + current.text.slice(to),
      mentions: [
        ...kept,
        { from, to: from + label.length, label, kind: "plugin" as const, pluginId: PLUGIN_ID, provider: PROVIDER_ID, id, icon: "Lock" },
      ].sort((a, b) => a.from - b.from),
    };
  });
  return done;
}

function SecretWatcher() {
  const composer = useComposer();
  const rpc = useRpc<typeof rpcContract>();
  const busy = useRef(false);
  const scanAvailable = useRef(true);
  const text = composer.draft.text;

  const scope = composer.scope;
  const threadId = scope.kind === "thread" || scope.kind === "queued-message" ? scope.threadId : null;

  // Lend this RPC client to the spoiler content script, which cannot use hooks.
  useEffect(() => {
    revealClient = rpc;
  }, [rpc]);

  const hide = async (raw: string, value: string) => {
    const { id, label } = await rpc.call("secret_put", { value, threadId });
    return insertPill(composer, raw, id, label);
  };

  // `||value||`: hide immediately.
  useEffect(() => {
    const match = findRawSecret(text);
    if (!match || busy.current) return;
    busy.current = true;
    hide(match.raw, match.value)
      .catch(() => {
        // The server still refuses to send a raw ||...|| secret.
      })
      .finally(() => {
        busy.current = false;
      });
  }, [text]);

  // Detected secrets: scan after a short pause.
  useEffect(() => {
    if (!scanAvailable.current || !TOKEN_LIKE_RE.test(text)) return;
    const timer = setTimeout(async () => {
      if (busy.current) return;
      busy.current = true;
      try {
        const { available, findings } = await rpc.call("secret_scan", { text });
        scanAvailable.current = available;
        for (const f of findings) await hide(f.secret, f.secret);
      } catch {
        // Detection is best effort; the server still blocks raw secrets on send.
      } finally {
        busy.current = false;
      }
    }, SCAN_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text]);

  return null;
}

// ---------- spoilers ----------
//
// Pills read like a Reddit or Discord spoiler: a solid block, as wide as the
// secret, sitting in the line of text. Clicking it fetches the value from the
// server and shows it in place, where it stays and can be selected and
// copied. The value only ever lives in the page, never in the message.

let revealClient: ReturnType<typeof useRpc<typeof rpcContract>> | null = null;

const PILL = `[data-prompt-mention-resource*='"pluginId":"${PLUGIN_ID}"']`;
const VALUE = "data-secret-guard-value";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const SPOILER_CSS = `
${PILL} {
  display: inline !important;
  max-width: none !important;
  margin: 0 !important;
  padding: 0 2px !important;
  border: 0 !important;
  border-radius: 3px !important;
  background: color-mix(in oklab, currentColor 78%, transparent) !important;
  font-family: ${MONO} !important;
  font-size: 0.9em !important;
  font-weight: inherit !important;
  line-height: inherit !important;
  vertical-align: baseline !important;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
  cursor: pointer !important;
  transition: background-color 150ms ease;
}
${PILL}:hover { background: color-mix(in oklab, currentColor 62%, transparent) !important; }
${PILL} > svg { display: none !important; }
${PILL} .truncate {
  display: inline !important;
  overflow: visible !important;
  white-space: normal !important;
  overflow-wrap: anywhere;
  color: transparent !important;
  user-select: none;
  -webkit-user-select: none;
}
${PILL}[data-secret-loading] { animation: secret-guard-pulse 900ms ease-in-out infinite alternate; }
@keyframes secret-guard-pulse { to { opacity: 0.55; } }
${PILL}[data-secret-revealed] {
  background: color-mix(in oklab, currentColor 9%, transparent) !important;
  cursor: text !important;
}
${PILL}[data-secret-revealed] .truncate { display: none !important; }
${PILL} [${VALUE}] {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text !important;
  -webkit-user-select: text !important;
}
${PILL} [${VALUE}][data-missing] { font-style: italic; opacity: 0.7; }
`;

function secretIdOf(pill: Element): string | null {
  try {
    const resource = JSON.parse(pill.getAttribute("data-prompt-mention-resource") ?? "") as { itemId?: string };
    const itemId = resource.itemId ?? "";
    return itemId.startsWith(`${PROVIDER_ID}:`) ? itemId.slice(PROVIDER_ID.length + 1) : itemId || null;
  } catch {
    return null;
  }
}

async function reveal(pill: HTMLElement) {
  if (pill.hasAttribute("data-secret-revealed") || pill.hasAttribute("data-secret-loading")) return;
  const id = secretIdOf(pill);
  if (!id || !revealClient) return;
  pill.setAttribute("data-secret-loading", "");
  try {
    const { value } = await revealClient.call("secret_reveal", { id });
    const span = document.createElement("span");
    span.setAttribute(VALUE, "");
    if (value === null) span.setAttribute("data-missing", "");
    span.textContent = value ?? "secret no longer exists";
    pill.append(span);
    pill.setAttribute("data-secret-revealed", "");
  } finally {
    pill.removeAttribute("data-secret-loading");
  }
}

function hideAll() {
  document.querySelectorAll(`${PILL} [${VALUE}]`).forEach((span) => span.remove());
  document.querySelectorAll(`${PILL}[data-secret-revealed]`).forEach((pill) => pill.removeAttribute("data-secret-revealed"));
}

export default definePluginApp((app) => {
  app.composer.customize({
    id: "secret-watcher",
    banners: [{ id: "watcher", chrome: "bare", component: SecretWatcher }],
  });
  app.contentScripts.register({
    id: "spoiler-pills",
    mount() {
      const style = document.createElement("style");
      style.dataset.secretGuard = "spoiler";
      style.textContent = SPOILER_CSS;
      document.head.append(style);

      // Like a Reddit spoiler: the first click reveals, and a revealed
      // spoiler is plain selectable text from then on. Pills never pass the
      // click on to the host.
      const onClick = (event: MouseEvent) => {
        const pill = (event.target as Element | null)?.closest?.(PILL);
        if (!(pill instanceof HTMLElement)) return;
        event.stopPropagation();
        if (pill.hasAttribute("data-secret-revealed")) return;
        event.preventDefault();
        void reveal(pill).catch(() => undefined);
      };
      document.addEventListener("click", onClick, true);

      return () => {
        document.removeEventListener("click", onClick, true);
        style.remove();
        hideAll();
      };
    },
  });
});
