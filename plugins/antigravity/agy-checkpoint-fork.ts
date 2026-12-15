import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SqliteDatabase, SqliteDatabaseClass } from "./agy-fork.ts";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STEP_INDEX_TABLES = [
  "steps",
  "gen_metadata",
  "executor_metadata",
  "parent_references",
  "battle_mode_infos",
] as const;
const PENDING_TTL_MS = 60 * 60 * 1000;

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function listTables(db: SqliteDatabase): Set<string> {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all();
  return new Set(rows.map(row => String(row.name)));
}

function hasColumn(db: SqliteDatabase, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all();
  return rows.some(row => String(row.name) === column);
}

/** Reads the next `steps.idx` (`MAX(idx) + 1`, or `0` if empty) for a conversation DB. */
export function readAgyNextStepIndex(
  appDataDir: string,
  providerThreadId: string,
  Database?: SqliteDatabaseClass,
): number | undefined {
  if (!Database || !UUID_PATTERN.test(providerThreadId)) return undefined;
  const dbPath = join(appDataDir, "conversations", `${providerThreadId}.db`);
  if (!existsSync(dbPath)) return undefined;
  let db: SqliteDatabase | undefined;
  try {
    db = new Database(dbPath, { readOnly: true });
    if (!listTables(db).has("steps") || !hasColumn(db, "steps", "idx")) return undefined;
    const row = db.prepare("SELECT COALESCE(MAX(idx) + 1, 0) AS nextIdx FROM steps").all()[0] as
      | { nextIdx?: unknown }
      | undefined;
    const nextIdx = Number(row?.nextIdx);
    return Number.isInteger(nextIdx) && nextIdx >= 0 ? nextIdx : undefined;
  } catch {
    return undefined;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close failures on read-only probes.
    }
  }
}

/** Truncates a copied Antigravity conversation DB to keep only steps with `idx < cutoffIdx`. */
export function truncateAgyForkDb(db: SqliteDatabase, cutoffIdx: number): void {
  if (!Number.isInteger(cutoffIdx) || cutoffIdx < 0) {
    throw new Error(`Invalid Antigravity checkpoint cutoff index: ${String(cutoffIdx)}`);
  }
  const tables = listTables(db);
  if (!tables.has("steps") || !hasColumn(db, "steps", "idx")) {
    throw new Error("Antigravity conversation database is missing expected steps(idx) schema");
  }
  for (const table of STEP_INDEX_TABLES) {
    if (!tables.has(table) || !hasColumn(db, table, "idx")) continue;
    db.prepare(`DELETE FROM ${quoteIdent(table)} WHERE idx >= ?`).run(cutoffIdx);
  }
}

function pendingCheckpointDir(stateDir: string): string {
  return join(stateDir, "checkpoints", "pending");
}

/** Stages a checkpoint cutoff index for the next `session/fork` of `sourceProviderThreadId`. */
export function stagePendingCheckpointFork(
  stateDir: string | undefined,
  sourceProviderThreadId: string,
  cutoffIdx: number,
): void {
  if (!stateDir || !UUID_PATTERN.test(sourceProviderThreadId)) return;
  if (!Number.isInteger(cutoffIdx) || cutoffIdx < 0) return;
  const dir = pendingCheckpointDir(stateDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const now = Date.now();
  // Prune orphaned pending files older than PENDING_TTL_MS.
  try {
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith(".json")) continue;
      const full = join(dir, entry);
      try {
        const parsed = JSON.parse(readFileSync(full, "utf8")) as { createdAt?: unknown };
        if (typeof parsed.createdAt !== "number" || now - parsed.createdAt > PENDING_TTL_MS) {
          rmSync(full, { force: true });
        }
      } catch {
        rmSync(full, { force: true });
      }
    }
  } catch {
    // Best-effort pruning.
  }
  const file = join(dir, `${sourceProviderThreadId}.json`);
  writeFileSync(file, JSON.stringify({ cutoffIdx, createdAt: now }), { mode: 0o600 });
}

/** Consumes and unlinks any staged checkpoint cutoff index for `sourceProviderThreadId`. */
export function takePendingCheckpointFork(
  stateDir: string | undefined,
  sourceProviderThreadId: string,
): number | undefined {
  if (!stateDir || !UUID_PATTERN.test(sourceProviderThreadId)) return undefined;
  const file = join(pendingCheckpointDir(stateDir), `${sourceProviderThreadId}.json`);
  if (!existsSync(file)) return undefined;
  try {
    const raw = readFileSync(file, "utf8");
    const parsed = JSON.parse(raw) as { cutoffIdx?: unknown; createdAt?: unknown };
    if (
      typeof parsed.createdAt === "number" &&
      Date.now() - parsed.createdAt <= PENDING_TTL_MS &&
      typeof parsed.cutoffIdx === "number" &&
      Number.isInteger(parsed.cutoffIdx) &&
      parsed.cutoffIdx >= 0
    ) {
      return parsed.cutoffIdx;
    }
  } catch {
    return undefined;
  } finally {
    rmSync(file, { force: true });
  }
  return undefined;
}

export interface CheckpointTracker {
  processInboundRequest(request: unknown, stateDir?: string): void;
  processStdoutMessage(message: unknown): boolean;
  onSessionEnded(threadId: string): void;
  dispose(): void;
}

/** Tracks `threadId -> providerThreadId` and attaches `providerCheckpointId` on `turn.boundary`. */
export function createCheckpointTracker(options: {
  resolveAppDataDir: (threadId: string) => string;
  loadSqlite: () => Promise<SqliteDatabaseClass | undefined>;
}): CheckpointTracker {
  const threadSessions = new Map<string, string>();
  const pendingInitIds = new Set<string | number>();
  let sqliteClass: SqliteDatabaseClass | undefined;
  let sqliteLoaded = false;
  void options.loadSqlite().then(db => {
    sqliteClass = db;
    sqliteLoaded = true;
  }).catch(() => {
    sqliteLoaded = true;
  });

  return {
    processInboundRequest(request: unknown, stateDir?: string): void {
      if (!request || typeof request !== "object" || Array.isArray(request)) return;
      const record = request as Record<string, any>;
      if (record.method === "initialize" && (typeof record.id === "string" || typeof record.id === "number")) {
        pendingInitIds.add(record.id);
        return;
      }
      if (record.method !== "thread/fork" || !record.params || typeof record.params !== "object") return;
      const { sourceProviderThreadId, sourceProviderCheckpointId } = record.params as Record<string, unknown>;
      if (typeof sourceProviderThreadId !== "string" || typeof sourceProviderCheckpointId === "undefined") return;
      if (typeof sourceProviderCheckpointId !== "string") return;
      const cutoffIdx = Number(sourceProviderCheckpointId);
      if (!Number.isInteger(cutoffIdx) || cutoffIdx < 0) return;
      stagePendingCheckpointFork(stateDir, sourceProviderThreadId, cutoffIdx);
    },

    processStdoutMessage(message: unknown): boolean {
      if (!message || typeof message !== "object" || Array.isArray(message)) return false;
      const record = message as Record<string, any>;
      if (!record.method && (typeof record.id === "string" || typeof record.id === "number") && pendingInitIds.delete(record.id)) {
        const capabilities = record.result?.capabilities;
        if (capabilities && typeof capabilities === "object" && capabilities.fork !== "checkpoint") {
          capabilities.fork = "checkpoint";
          return true;
        }
        return false;
      }
      const params = record.params;
      if (!params || typeof params !== "object") return false;

      if (record.method === "thread/identity") {
        if (typeof params.threadId === "string" && typeof params.providerThreadId === "string") {
          threadSessions.set(params.threadId, params.providerThreadId);
        }
        return false;
      }

      if (record.method === "thread/delta" && typeof params.threadId === "string" && Array.isArray(params.deltas)) {
        if (!sqliteLoaded || !sqliteClass) return false;
        const providerThreadId = threadSessions.get(params.threadId);
        if (!providerThreadId) return false;
        let changed = false;
        for (const delta of params.deltas) {
          if (
            delta &&
            typeof delta === "object" &&
            delta.kind === "turn.boundary" &&
            delta.providerCheckpointId === undefined
          ) {
            const nextIdx = readAgyNextStepIndex(
              options.resolveAppDataDir(params.threadId),
              providerThreadId,
              sqliteClass,
            );
            if (nextIdx !== undefined) {
              delta.providerCheckpointId = String(nextIdx);
              changed = true;
            }
          }
        }
        return changed;
      }

      return false;
    },

    onSessionEnded(threadId: string): void {
      threadSessions.delete(threadId);
    },

    dispose(): void {
      threadSessions.clear();
      pendingInitIds.clear();
    },
  };
}
