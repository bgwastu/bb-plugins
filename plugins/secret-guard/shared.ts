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

/** Fixed-width masking avoids exposing the secret's length in the composer. */
export const pillLabel = (_value: string) => "••••";
