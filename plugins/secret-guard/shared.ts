// Values shared by server.ts and app.tsx. No Node imports: app.tsx bundles
// this file for the browser.
export const PLUGIN_ID = "secret-guard";
export const PROVIDER_ID = "secret";

/** How agents refer to a hidden secret, e.g. `secret:ab12cd`. */
export const secretRef = (id: string) => `${PROVIDER_ID}:${id}`;

/**
 * Code spans and fenced blocks are matched first so a marker inside them is
 * skipped. Otherwise `||secret||` hides `secret`, like a Discord or Reddit
 * spoiler. The secret must not start or end with a space or contain `|` or a
 * line break, so `a || b || c` and Markdown tables are left alone.
 */
const SCAN_RE = /```[\s\S]*?(?:```|$)|`[^`\n]+`|\|\|([^\s|](?:[^|\n]*[^\s|])?)\|\|/g;

export interface RawSecret {
  /** The whole marker, `||secret||`. */
  raw: string;
  /** The secret inside it. */
  value: string;
}

/** The first `||secret||` outside code, or null. */
export function findRawSecret(text: string): RawSecret | null {
  for (const match of text.matchAll(SCAN_RE)) {
    if (match[1] !== undefined) return { raw: match[0], value: match[1] };
  }
  return null;
}

/** Longest mask; longer secrets still show this many bullets. */
const MAX_MASK = 128;

/**
 * One bullet per character. The spoiler draws the bullets and the revealed
 * value in the same monospace font, so the hidden block is as wide as the
 * secret, as with a Reddit spoiler.
 */
export const pillLabel = (value: string) => "•".repeat(Math.max(1, Math.min(value.length, MAX_MASK)));
