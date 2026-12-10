// Secret Guard composer watcher.
//
// An invisible composer banner watches the draft and swaps secrets for
// spoiler pills:
// - `##value##` is hidden at once;
// - anything gitleaks recognizes is hidden after a short pause.
// The value goes to the server (stored encrypted); the draft keeps only the pill.
// A content script styles these pills as spoilers everywhere in the app.
import { useEffect, useRef } from "react";
import { definePluginApp, useComposer, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import { PLUGIN_ID, PROVIDER_ID, RAW_SECRET_RE, markerValue } from "./shared";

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

  const hide = async (raw: string, value: string) => {
    const { id, label } = await rpc.call("secret_put", { value, threadId });
    return insertPill(composer, raw, id, label);
  };

  // `##value##`: hide immediately.
  useEffect(() => {
    const match = RAW_SECRET_RE.exec(text);
    if (!match || busy.current) return;
    busy.current = true;
    hide(match[0], markerValue(match))
      .catch(() => {
        // The server still refuses to send a raw ##...## secret.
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

/** Draw this plugin's pills as spoilers: a muted bar, blurred until hovered. */
const SPOILER_CSS = `
[data-prompt-mention-resource*='"pluginId":"${PLUGIN_ID}"'] {
  background: color-mix(in oklab, currentColor 14%, transparent) !important;
  border-color: transparent !important;
  border-radius: 4px !important;
  padding-left: 6px !important;
  padding-right: 6px !important;
  cursor: default;
}
[data-prompt-mention-resource*='"pluginId":"${PLUGIN_ID}"'] svg { display: none !important; }
[data-prompt-mention-resource*='"pluginId":"${PLUGIN_ID}"'] .truncate {
  filter: blur(5px);
  transition: filter 120ms ease;
  user-select: none;
}
[data-prompt-mention-resource*='"pluginId":"${PLUGIN_ID}"']:hover .truncate { filter: none; }
`;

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
      return () => style.remove();
    },
  });
});
