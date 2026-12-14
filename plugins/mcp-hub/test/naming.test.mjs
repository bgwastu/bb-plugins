import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { toolName } from "../src/mcp/naming.ts";
import { MCP_MIGRATIONS } from "../src/storage/schema.ts";

const CASES = [
  ["web", "search", "web_search"],
  ["composio", "COMPOSIO_SEARCH_TOOLS", "COMPOSIO_SEARCH_TOOLS"],
  ["my-crm", "my_crm_find", "my_crm_find"],
  ["web", "webhooks_list", "web_webhooks_list"],
  ["web", "web", "web_web"],
];

test("a tool that already carries its server's name does not get it twice", () => {
  for (const [server, upstream, name] of CASES) assert.equal(toolName(server, upstream, new Set()), name);
  assert.equal(toolName("composio", "COMPOSIO_X", new Set(["COMPOSIO_X"])), "COMPOSIO_X_2");
});

test("stored names are shortened the same way", () => {
  const db = new Database(":memory:");
  for (const migration of MCP_MIGRATIONS.slice(0, -1)) db.exec(migration);
  const insert = db.prepare(`INSERT INTO hub_tools
    (server_id, upstream_name, name, description, input_schema, synced_at) VALUES (?, ?, ?, '', '{}', 0)`);
  for (const [server, upstream] of CASES) insert.run(server, upstream, `${server}_${upstream}`);
  db.exec(MCP_MIGRATIONS.at(-1));
  const stored = db.prepare("SELECT name FROM hub_tools WHERE server_id = ? AND upstream_name = ?");
  for (const [server, upstream, name] of CASES) assert.equal(stored.get(server, upstream).name, name);
});
