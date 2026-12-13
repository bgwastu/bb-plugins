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
  /** Where `raw` starts in the scanned text. */
  index: number;
}

/** Every `||secret||` outside code, in order. */
export function findRawSecrets(text: string): RawSecret[] {
  const found: RawSecret[] = [];
  for (const match of text.matchAll(SCAN_RE)) {
    if (match[1] !== undefined) found.push({ raw: match[0], value: match[1], index: match.index });
  }
  return found;
}

/** The first `||secret||` outside code, or null. */
export const findRawSecret = (text: string): RawSecret | null => findRawSecrets(text)[0] ?? null;

/** `text` with every `||secret||` blanked out, keeping offsets. */
export const blankRawSecrets = (text: string) =>
  text.replace(SCAN_RE, (match, value: string | undefined) => (value === undefined ? match : " ".repeat(match.length)));

/** The marker for `value`, or null if `||value||` would not read back as exactly that secret. */
export function rawFor(value: string): string | null {
  const raw = `||${value}||`;
  const found = findRawSecrets(raw);
  return found.length === 1 && found[0]?.raw === raw ? raw : null;
}

/** Longest mask; longer secrets still show this many bullets. */
const MAX_MASK = 128;

/**
 * One bullet per character. The spoiler draws the bullets and the revealed
 * value in the same monospace font, so the hidden block is as wide as the
 * secret, as with a Reddit spoiler.
 */
export const pillLabel = (value: string) => "•".repeat(Math.max(1, Math.min(value.length, MAX_MASK)));
