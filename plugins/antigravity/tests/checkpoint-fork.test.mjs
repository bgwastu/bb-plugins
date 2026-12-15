import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { forkAgyConversation } from "../agy-fork.ts";
import {
  readAgyNextStepIndex,
  stagePendingCheckpointFork,
  takePendingCheckpointFork,
} from "../agy-checkpoint-fork.ts";

test("checkpoint fork truncates copied DB at cutoffIdx without mutating source", () => {
  const root = mkdtempSync(join(tmpdir(), "agy-checkpoint-test-"));
  try {
    const appDataDir = join(root, "appData");
    const convDir = join(appDataDir, "conversations");
    const stateDir = join(root, "state");
    mkdirSync(convDir, { recursive: true });

    const sourceId = randomUUID();
    const trajId = randomUUID();
    const sourcePath = join(convDir, `${sourceId}.db`);
    const db = new DatabaseSync(sourcePath);
    db.exec(`
      CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL, metadata BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    `);
    db.prepare("INSERT INTO trajectory_meta (trajectory_id, cascade_id) VALUES (?, ?)").run(trajId, sourceId);
    for (let idx = 0; idx < 6; idx++) {
      db.prepare("INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)").run(
        idx,
        idx % 2 === 0 ? 14 : 15,
        Buffer.from(sourceId),
      );
      db.prepare("INSERT INTO gen_metadata (idx, data) VALUES (?, ?)").run(idx, Buffer.from(trajId));
    }
    db.close();

    assert.equal(readAgyNextStepIndex(appDataDir, sourceId, DatabaseSync), 6);

    stagePendingCheckpointFork(stateDir, sourceId, 2);
    const cutoff = takePendingCheckpointFork(stateDir, sourceId);
    assert.equal(cutoff, 2);
    // Consumed once, second take returns undefined.
    assert.equal(takePendingCheckpointFork(stateDir, sourceId), undefined);

    const forkedId = forkAgyConversation(appDataDir, sourceId, DatabaseSync, undefined, () => {}, cutoff);
    assert.notEqual(forkedId, sourceId);
    assert.equal(readAgyNextStepIndex(appDataDir, forkedId, DatabaseSync), 2);
    // Source DB remains untouched.
    assert.equal(readAgyNextStepIndex(appDataDir, sourceId, DatabaseSync), 6);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
