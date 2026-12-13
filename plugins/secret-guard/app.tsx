// Secret Guard composer watcher.
//
// An invisible composer banner watches the draft and swaps secrets for
// spoiler pills:
// - `||value||` is hidden as soon as the caret is not inside it, like a
//   Discord or Reddit spoiler;
// - anything gitleaks recognizes is hidden after a short pause.
// The value goes to the server (stored encrypted); the draft keeps only the pill.
// A content script styles these pills as spoilers everywhere in the app.
// Clicking one in a message reveals it; clicking one in the composer turns it
// back into `||value||` text to edit, hidden again once the caret leaves it.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { definePluginApp, useComposer, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import { PLUGIN_ID, PROVIDER_ID, blankRawSecrets, findRawSecrets, rawFor, type RawSecret } from "./shared";

const SCAN_DELAY_MS = 500;
/** Skip gitleaks unless the draft has a token-like run of 16+ characters. */
const TOKEN_LIKE_RE = /[A-Za-z0-9_\-+/=.]{16,}/;

type Composer = ReturnType<typeof useComposer>;
type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;
type Mention = Composer["draft"]["mentions"][number];

/** An RPC client for the content script, which cannot use hooks. */
let rpcClient: Rpc | null = null;
/** Every mounted composer, so a click on a pill can open it for editing. */
const composers = new Set<Composer>();
/**
 * Spoilers opened for editing, by value, so closing one unchanged puts its
 * secret back without storing a copy.
 */
const opened = new Map<string, { id: string; label: string; composer: Composer }>();

const isSecretPill = (m: Mention, id: string) =>
  m.kind === "plugin" && m.pluginId === PLUGIN_ID && m.provider === PROVIDER_ID && m.id === id;

/**
 * Swap the first occurrence of `raw` in the draft for a pill. A secret found
 * by the scan is only looked for outside `||...||` markers, so one being
 * edited is left alone.
 */
function insertPill(composer: Composer, raw: string, id: string, label: string, outsideMarkers = false): boolean {
  const caret = markCaret(raw, label);
  let done = false;
  composer.replace((current) => {
    const from = (outsideMarkers ? blankRawSecrets(current.text) : current.text).indexOf(raw);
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
  // Replacing the draft sends the caret to the end; put it back.
  if (done && caret) void restoreCaret(caret);
  return done;
}

/** Swap the `nth` pill for secret `id` back to `raw` text. Returns its label, or null if this draft has no such pill. */
function openPill(composer: Composer, id: string, nth: number, raw: string): string | null {
  let label: string | null = null;
  composer.replace((current) => {
    const mine = current.mentions.filter((m) => isSecretPill(m, id));
    const pill = mine[nth] ?? mine[0];
    if (!pill) return current;
    const delta = raw.length - (pill.to - pill.from);
    label = pill.label;
    return {
      text: current.text.slice(0, pill.from) + raw + current.text.slice(pill.to),
      mentions: current.mentions
        .filter((m) => m !== pill)
        .map((m) => (m.from >= pill.to ? { ...m, from: m.from + delta, to: m.to + delta } : m)),
    };
  });
  return label;
}

// ---------- the caret ----------
//
// A `||secret||` stays raw text while the caret is inside it, so it can be
// edited, and is hidden once the caret leaves or the composer loses focus.

const EDITOR = '[contenteditable="true"]';

/** A spoiler just opened, kept raw until the caret lands in it. */
let pendingRaw: string | null = null;

const LOCKED = '[contenteditable="false"]';

/** The paragraphs of a composer, or the composer itself if it has none. */
function blocksOf(root: Element): Element[] {
  const blocks: Element[] = Array.from(root.querySelectorAll("p"));
  return blocks.length > 0 ? blocks : [root];
}

/** The block a node is in. */
function blockOf(root: Element, el: Element): Element {
  const p = el.closest("p");
  return p && root.contains(p) ? p : root;
}

/** Characters from the start of `block` to a caret position. */
function offsetIn(block: Element, node: Node, offset: number): number | null {
  const range = document.createRange();
  try {
    range.setStart(block, 0);
    range.setEnd(node, offset);
  } catch {
    return null;
  }
  return range.toString().length;
}

type Point = { node: Node; offset: number };

/**
 * The caret position `offset` characters into `block`, counting a pill's
 * label as its text. Never inside a pill: a position within one snaps to
 * just after it.
 */
function pointAt(block: Element, offset: number): Point | null {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let left = offset;
  let afterPill: Point | null = null;
  let lastPill: Element | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const pill = node.parentElement?.closest(LOCKED);
    if (pill && pill !== block && block.contains(pill) && pill.parentNode) {
      if (pill === lastPill) continue;
      lastPill = pill;
      const index = Array.prototype.indexOf.call(pill.parentNode.childNodes, pill);
      const size = pill.textContent?.length ?? 0;
      if (left <= 0) return { node: pill.parentNode, offset: index };
      if (left < size) return { node: pill.parentNode, offset: index + 1 };
      left -= size;
      afterPill = { node: pill.parentNode, offset: index + 1 };
      continue;
    }
    if (left <= node.length) return { node, offset: left };
    left -= node.length;
    afterPill = null;
  }
  return left === 0 ? afterPill : null;
}

/** Where the caret should be after `raw` in its block becomes `label`. */
interface CaretMark {
  root: HTMLElement;
  block: number;
  offset: number;
  raw: string;
  at: number;
}

function markCaret(raw: string, label: string): CaretMark | null {
  const selection = document.getSelection();
  const node = selection?.focusNode;
  const el = node instanceof Element ? node : node?.parentElement;
  const root = el?.closest(EDITOR);
  if (!selection || !node || !el || !(root instanceof HTMLElement) || document.activeElement !== root) return null;
  const block = blockOf(root, el);
  let offset = offsetIn(block, node, selection.focusOffset);
  if (offset === null) return null;
  const at = (block.textContent ?? "").indexOf(raw);
  if (at >= 0 && offset >= at + raw.length) offset += label.length - raw.length;
  else if (at >= 0 && offset > at) offset = at + label.length;
  return { root, block: blocksOf(root).indexOf(block), offset, raw, at };
}

async function restoreCaret(mark: CaretMark) {
  for (let frame = 0; frame < 10; frame++) {
    await nextFrame();
    const block = blocksOf(mark.root)[mark.block];
    if (!block || document.activeElement !== mark.root) return;
    // Not redrawn yet.
    if (mark.at >= 0 && (block.textContent ?? "").startsWith(mark.raw, mark.at)) continue;
    const point = pointAt(block, mark.offset);
    if (point) document.getSelection()?.setBaseAndExtent(point.node, point.offset, point.node, point.offset);
    return;
  }
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** The `||secret||` around a caret position in a focused composer, if any. */
function spotAt(node: Node | null, offset: number): { secret: RawSecret; block: Element } | null {
  const el = node instanceof Element ? node : node?.parentElement;
  const root = el?.closest(EDITOR);
  if (!node || !el || !root || !root.contains(document.activeElement)) return null;
  const block = blockOf(root, el);
  const at = offsetIn(block, node, offset);
  if (at === null) return null;
  const secret = findRawSecrets(block.textContent ?? "").find((s) => s.index < at && at < s.index + s.raw.length);
  return secret ? { secret, block } : null;
}

/** The `||secret||` markers being edited right now. */
function editingRaws(): Set<string> {
  const raws = new Set<string>();
  if (pendingRaw) raws.add(pendingRaw);
  const selection = document.getSelection();
  if (selection) {
    for (const [node, offset] of [
      [selection.anchorNode, selection.anchorOffset],
      [selection.focusNode, selection.focusOffset],
    ] as const) {
      const spot = spotAt(node, offset);
      if (spot) raws.add(spot.secret.raw);
    }
  }
  return raws;
}

const editingKey = () => [...editingRaws()].sort().join("\n");

const caretListeners = new Set<() => void>();
const CARET_EVENTS = ["selectionchange", "focusin", "focusout"] as const;
const notifyCaret = () => caretListeners.forEach((listener) => listener());

function subscribeCaret(listener: () => void) {
  caretListeners.add(listener);
  if (caretListeners.size === 1) for (const type of CARET_EVENTS) document.addEventListener(type, notifyCaret, true);
  return () => {
    caretListeners.delete(listener);
    if (caretListeners.size === 0) for (const type of CARET_EVENTS) document.removeEventListener(type, notifyCaret, true);
  };
}

function SecretWatcher() {
  const composer = useComposer();
  const rpc = useRpc<typeof rpcContract>();
  const busy = useRef(false);
  const scanAvailable = useRef(true);
  const text = composer.draft.text;
  // Re-check when the caret enters or leaves a `||secret||`.
  const editing = useSyncExternalStore(subscribeCaret, editingKey);

  const scope = composer.scope;
  const threadId = scope.kind === "thread" || scope.kind === "queued-message" ? scope.threadId : null;

  useEffect(() => {
    rpcClient = rpc;
  }, [rpc]);

  useEffect(() => {
    composers.add(composer);
    return () => {
      composers.delete(composer);
    };
  }, [composer]);

  const hide = async (raw: string, value: string, outsideMarkers = false) => {
    const { id, label } = await rpc.call("secret_put", { value, threadId });
    return insertPill(composer, raw, id, label, outsideMarkers);
  };

  // `||value||`: hide at once, unless the caret is in it.
  useEffect(() => {
    if (busy.current) return;
    const keep = editingRaws();
    const match = findRawSecrets(text).find((s) => !keep.has(s.raw));
    if (!match) return;
    const known = opened.get(match.value);
    if (known?.composer === composer) {
      // Closed unchanged: put the same secret back.
      opened.delete(match.value);
      insertPill(composer, match.raw, known.id, known.label);
      return;
    }
    busy.current = true;
    hide(match.raw, match.value)
      .catch(() => {
        // The server still refuses to send a raw ||...|| secret.
      })
      .finally(() => {
        busy.current = false;
      });
  }, [text, editing]);

  // Detected secrets: scan after a short pause. `||...||` is handled above.
  useEffect(() => {
    const plain = blankRawSecrets(text);
    if (!scanAvailable.current || !TOKEN_LIKE_RE.test(plain)) return;
    const timer = setTimeout(async () => {
      if (busy.current) return;
      busy.current = true;
      try {
        const { available, findings } = await rpc.call("secret_scan", { text: plain });
        scanAvailable.current = available;
        for (const f of findings) await hide(f.secret, f.secret, true);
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
// secret, sitting in the line of text. Clicking one in a message fetches the
// value from the server and shows it in place, where it stays and can be
// selected and copied. Clicking one in the composer opens it as `||value||`
// text with the caret inside. The value only ever lives in the page, never in
// a sent message.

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

/** Fetch a pill's value, pulsing the pill meanwhile. Undefined if it is busy or unknown. */
async function fetchValue(pill: HTMLElement): Promise<string | null | undefined> {
  if (pill.hasAttribute("data-secret-revealed") || pill.hasAttribute("data-secret-loading")) return undefined;
  const id = secretIdOf(pill);
  if (!id || !rpcClient) return undefined;
  pill.setAttribute("data-secret-loading", "");
  try {
    return (await rpcClient.call("secret_reveal", { id })).value;
  } finally {
    pill.removeAttribute("data-secret-loading");
  }
}

function showValue(pill: HTMLElement, value: string | null) {
  const span = document.createElement("span");
  span.setAttribute(VALUE, "");
  if (value === null) span.setAttribute("data-missing", "");
  span.textContent = value ?? "secret no longer exists";
  pill.append(span);
  pill.setAttribute("data-secret-revealed", "");
}

async function reveal(pill: HTMLElement) {
  const value = await fetchValue(pill);
  if (value !== undefined) showValue(pill, value);
}

/** Put the caret before the closing `||` of `raw` in `root`. */
function placeCaret(root: HTMLElement, raw: string): boolean {
  for (const block of blocksOf(root)) {
    const at = (block.textContent ?? "").indexOf(raw);
    if (at < 0) continue;
    const point = pointAt(block, at + raw.length - 2);
    if (!point) return false;
    root.focus({ preventScroll: true });
    document.getSelection()?.setBaseAndExtent(point.node, point.offset, point.node, point.offset);
    return true;
  }
  return false;
}

/** Open a composer pill as `||value||` text with the caret inside. */
async function edit(pill: HTMLElement, root: HTMLElement) {
  const id = secretIdOf(pill);
  if (!id) return;
  // The same secret can appear more than once; open the one clicked.
  const nth = Array.from(root.querySelectorAll(PILL)).filter((p) => secretIdOf(p) === id).indexOf(pill);
  const value = await fetchValue(pill);
  if (value === undefined) return;
  const raw = value === null ? null : rawFor(value);
  if (value === null || raw === null) {
    // Gone, or a value `||...||` cannot hold (a line break, a `|`, edge
    // spaces): show it instead.
    showValue(pill, value);
    return;
  }

  pendingRaw = raw;
  let label: string | null = null;
  let owner: Composer | null = null;
  for (const composer of composers) {
    try {
      label = openPill(composer, id, Math.max(nth, 0), raw);
    } catch {
      // That composer closed.
    }
    if (label !== null) {
      owner = composer;
      break;
    }
  }
  if (label === null || owner === null) {
    pendingRaw = null;
    showValue(pill, value);
    return;
  }
  opened.set(value, { id, label, composer: owner });

  // The editor redraws on its own schedule; wait for the text to appear.
  for (let frame = 0; frame < 10 && !placeCaret(root, raw); frame++) await nextFrame();
  await nextFrame();
  if (pendingRaw === raw) pendingRaw = null;
  notifyCaret();
}

/** Enter or Escape inside an open spoiler closes it instead of sending. */
function closeOnKey(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented) return;
  if (event.key !== "Escape" && !(event.key === "Enter" && !event.shiftKey)) return;
  const selection = document.getSelection();
  const spot = selection?.isCollapsed ? spotAt(selection.focusNode, selection.focusOffset) : null;
  if (!selection || !spot) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const point = pointAt(spot.block, spot.secret.index + spot.secret.raw.length);
  if (point) selection.setBaseAndExtent(point.node, point.offset, point.node, point.offset);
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

      // In a message, like a Reddit spoiler: the first click reveals, and a
      // revealed spoiler is plain selectable text from then on. In the
      // composer, a click opens it for editing. Pills never pass the click
      // on to the host.
      const onClick = (event: MouseEvent) => {
        const pill = (event.target as Element | null)?.closest?.(PILL);
        if (!(pill instanceof HTMLElement)) return;
        event.stopPropagation();
        if (pill.hasAttribute("data-secret-revealed")) return;
        event.preventDefault();
        const root = pill.closest(EDITOR);
        const done = root instanceof HTMLElement ? edit(pill, root) : reveal(pill);
        void done.catch(() => undefined);
      };
      document.addEventListener("click", onClick, true);
      document.addEventListener("keydown", closeOnKey, true);

      return () => {
        document.removeEventListener("click", onClick, true);
        document.removeEventListener("keydown", closeOnKey, true);
        style.remove();
        hideAll();
      };
    },
  });
});
