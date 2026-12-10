// Values shared by server.ts and app.tsx. No Node imports: app.tsx bundles
// this file for the browser.
export const PLUGIN_ID = "secret-guard";
export const PROVIDER_ID = "secret";
/**
 * Typed secret marker: `##secret##`. The secret must not start or end with a
 * space or contain `#` or a line break, so Markdown like `## Heading ##` is
 * left alone.
 */
export const RAW_SECRET_RE = /##([^\s#](?:[^#\n]*[^\s#])?)##/;
/** The secret inside a RAW_SECRET_RE match. */
export const markerValue = (m: RegExpExecArray) => m[1]!;
/** Env var name the agent uses for a secret id, e.g. SECRET_k3f9a2. */
export const envName = (id: string) => `SECRET_${id}`;
export const ENV_NAME_RE = /\bSECRET_([a-z0-9]{6})\b/g;

/**
 * The pill's stored text: one bullet per character, so the hidden spoiler is
 * exactly as wide as the revealed value (both are drawn in a monospace font).
 */
export const pillLabel = (value: string) => "•".repeat(Math.min(value.length, 256));

/** What the agent is told instead of the value. */
export function excerpt(value: string): string {
  const v = value.trim();
  // Only long tokens show their ends; 8 characters of a short password is too much.
  if (v.length >= 32) return `${v.slice(0, 4)}…${v.slice(-4)}`;
  return `secret · ${v.length} chars`;
}
