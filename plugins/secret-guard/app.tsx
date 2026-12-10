// Secret Guard composer watcher.
//
// An invisible composer banner watches the draft and swaps secrets for 🔒
// pills:
// - `##{value}##` is hidden at once;
// - anything gitleaks recognizes is hidden after a short pause, with Undo
//   in case it was not really a secret.
// The value goes to the server (stored encrypted); the draft keeps only the pill.
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { definePluginApp, useComposer, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import { PLUGIN_ID, PROVIDER_ID, RAW_SECRET_RE } from "./shared";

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

/** Put the raw text back in place of the pill with this id. */
function removePill(composer: Composer, id: string, raw: string) {
  composer.replace((current) => {
    const pill = current.mentions.find((m) => m.kind === "plugin" && m.pluginId === PLUGIN_ID && m.id === id);
    if (!pill) return current;
    const delta = raw.length - (pill.to - pill.from);
    return {
      text: current.text.slice(0, pill.from) + raw + current.text.slice(pill.to),
      mentions: current.mentions
        .filter((m) => m !== pill)
        .map((m) => (m.from >= pill.to ? { ...m, from: m.from + delta, to: m.to + delta } : m)),
    };
  });
}

function SecretWatcher() {
  const composer = useComposer();
  const rpc = useRpc<typeof rpcContract>();
  const busy = useRef(false);
  const ignored = useRef(new Set<string>());
  const scanAvailable = useRef(true);
  const text = composer.draft.text;

  const scope = composer.scope;
  const threadId = scope.kind === "thread" || scope.kind === "queued-message" ? scope.threadId : null;

  const hide = async (raw: string, value: string) => {
    const { id, label } = await rpc.call("secret_put", { value, threadId });
    return insertPill(composer, raw, id, label) ? id : null;
  };

  // `##{value}##`: hide immediately.
  useEffect(() => {
    const match = RAW_SECRET_RE.exec(text);
    if (!match || busy.current) return;
    busy.current = true;
    hide(match[0], match[1]!)
      .then((id) => {
        if (id) toast("🔒 Secret hidden", { description: "Only the agent's tools can use it." });
      })
      .catch(() => toast.error("Couldn't hide the secret. Remove it before sending."))
      .finally(() => {
        busy.current = false;
      });
  }, [text]);

  // Detected secrets: scan after a pause, hide with Undo.
  useEffect(() => {
    if (!scanAvailable.current || !TOKEN_LIKE_RE.test(text)) return;
    const timer = setTimeout(async () => {
      if (busy.current) return;
      busy.current = true;
      try {
        const { available, findings } = await rpc.call("secret_scan", { text });
        scanAvailable.current = available;
        for (const f of findings) {
          if (ignored.current.has(f.secret)) continue;
          const id = await hide(f.secret, f.secret);
          if (!id) continue;
          toast("🔒 Secret hidden", {
            description: `Looked like ${f.rule}.`,
            action: {
              label: "Undo",
              onClick: () => {
                ignored.current.add(f.secret);
                removePill(composer, id, f.secret);
              },
            },
          });
        }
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

export default definePluginApp((app) => {
  app.composer.customize({
    id: "secret-watcher",
    banners: [{ id: "watcher", chrome: "bare", component: SecretWatcher }],
  });
});
