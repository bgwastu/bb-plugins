// Dotenv reconciliation for `bb secret-guard write-env`. It matches BB's
// built-in `bb secret request --write-env`: an existing `NAME=` line is
// updated in place (keeping `export` and any trailing comment), a missing one
// is appended, and nothing else in the file changes.

export const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const assignment = (name: string) => new RegExp(`^(\\s*(?:export\\s+)?${name}\\s*=\\s*)(.*)$`, "u");
const ANY_ASSIGNMENT = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*(.*)$/u;

function hasClosingQuote(value: string, quote: string): boolean {
  let escaped = false;
  for (let i = 1; i < value.length; i += 1) {
    const ch = value[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote === '"' && ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === quote) return true;
  }
  return false;
}

/** Throws when the file can't be rewritten line by line without risk. */
export function assertReconcilable(content: string, names: readonly string[]): void {
  const lines = content.split(/\r?\n/u);
  for (const line of lines) {
    const value = ANY_ASSIGNMENT.exec(line)?.[1] ?? "";
    const quote = value[0];
    if ((quote === "'" || quote === '"') && !hasClosingQuote(value, quote)) {
      throw new Error("The dotenv file has a multiline quoted value, so it can't be updated safely.");
    }
  }
  for (const name of names) {
    const re = assignment(name);
    if (lines.filter((line) => re.test(line)).length > 1) {
      throw new Error(`The dotenv file assigns ${name} more than once. Remove the duplicate first.`);
    }
  }
}

function encodeValue(value: string): string {
  if (!value.includes("'")) return `'${value}'`;
  if (!value.includes('"') && !/\\[nr]/u.test(value)) return `"${value}"`;
  if (value === value.trim() && !value.includes("#")) return value;
  throw new Error("This secret can't be written as a single dotenv value.");
}

/** A trailing ` # comment` after an unquoted value, kept on update. */
function trailingComment(value: string): string {
  let quote: string | null = null;
  let escaped = false;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote === '"') {
      escaped = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = quote === ch ? null : (quote ?? ch);
      continue;
    }
    if (ch !== "#" || quote !== null || i === 0 || !/\s/u.test(value[i - 1] ?? "")) continue;
    let start = i;
    while (start > 0 && /\s/u.test(value[start - 1] ?? "")) start -= 1;
    return value.slice(start);
  }
  return "";
}

export interface Reconciled {
  content: string;
  added: number;
  updated: number;
  unchanged: number;
}

export function reconcileDotenv(content: string, values: Readonly<Record<string, string>>): Reconciled {
  const names = Object.keys(values);
  assertReconcilable(content, names);
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const endsWithEol = content.endsWith("\n");
  const lines = content.length === 0 ? [] : content.split(/\r?\n/u);
  if (endsWithEol) lines.pop();

  let added = 0;
  let updated = 0;
  let unchanged = 0;
  const missing = new Set(names);
  const next = lines.map((line) => {
    for (const name of names) {
      const match = assignment(name).exec(line);
      if (!match) continue;
      missing.delete(name);
      const rewritten = `${match[1]}${encodeValue(values[name]!)}${trailingComment(match[2] ?? "")}`;
      if (rewritten === line) unchanged += 1;
      else updated += 1;
      return rewritten;
    }
    return line;
  });
  for (const name of names) {
    if (!missing.has(name)) continue;
    next.push(`${name}=${encodeValue(values[name]!)}`);
    added += 1;
  }
  const joined = next.join(eol);
  return {
    content: joined.length === 0 ? "" : `${joined}${endsWithEol || added > 0 ? eol : ""}`,
    added,
    updated,
    unchanged,
  };
}
