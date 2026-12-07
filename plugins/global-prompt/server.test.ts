import assert from "node:assert/strict";
import { test } from "node:test";
import definePlugin from "./server.ts";

type Handlers = Record<string, (input: any) => Promise<any>>;

interface Written { hostId?: string; path: string; rootPath: string; content: string; expectedSha256: string | null }

/** A `bb` with only what server.ts touches; `files` maps a path to its content. */
function setup(options: { files?: Record<string, string>; sources?: { hostId: string; path: string; isDefault: boolean }[]; stale?: boolean } = {}) {
  const files = { ...options.files };
  const written: Written[] = [];
  let handlers: Handlers = {};
  const project = { id: "p1", name: "Site", sources: options.sources ?? [{ hostId: "h1", path: "/work/site", isDefault: true }] };
  const bb = {
    server: { experimental_dataDir: "/srv/bb" },
    rpc: { register: (_contract: unknown, registered: Handlers) => { handlers = registered; } },
    sdk: {
      hosts: { list: async () => [{ id: "h1", name: "Air" }] },
      projects: { list: async () => [project], get: async () => project },
      files: {
        read: async ({ path }: { path: string }) => {
          if (!(path in files)) throw Object.assign(new Error("not found"), { status: 404 });
          return { content: files[path], contentEncoding: "utf8", sha256: `sha:${files[path]}` };
        },
        write: async (input: Written) => {
          if (options.stale) return { outcome: "conflict", currentSha256: "sha:theirs" };
          written.push(input);
          files[input.path] = input.content;
          return { outcome: "written", sha256: `sha:${input.content}` };
        },
      },
    },
  };
  definePlugin(bb as never);
  return { handlers, written };
}

test("global scope is <dataDir>/AGENTS.md on the server's own machine; a missing file reads as empty", async () => {
  const { handlers } = setup();
  const doc = await handlers.read({ scope: { kind: "global" } });
  assert.deepEqual(doc, { path: "/srv/bb/AGENTS.md", host: null, content: "", sha256: null });
});

test("project scope reads <default source>/.bb/AGENTS.md on that source's machine", async () => {
  const { handlers } = setup({
    sources: [{ hostId: "h0", path: "/other", isDefault: false }, { hostId: "h1", path: "/work/site/", isDefault: true }],
    files: { "/work/site/.bb/AGENTS.md": "be brief" },
  });
  const doc = await handlers.read({ scope: { kind: "project", projectId: "p1" } });
  assert.deepEqual(doc, { path: "/work/site/.bb/AGENTS.md", host: "Air", content: "be brief", sha256: "sha:be brief" });
});

test("a project without a folder is an error, not a write to some other path", async () => {
  const { handlers } = setup({ sources: [] });
  await assert.rejects(handlers.read({ scope: { kind: "project", projectId: "p1" } }), /no folder/);
});

test("write creates parents and passes the hash the edit started from", async () => {
  const { handlers, written } = setup();
  const result = await handlers.write({ scope: { kind: "project", projectId: "p1" }, content: "use tabs", expectedSha256: null });
  assert.deepEqual(result, { saved: true, sha256: "sha:use tabs" });
  assert.equal(written[0].hostId, "h1");
  assert.equal(written[0].path, "/work/site/.bb/AGENTS.md");
  assert.equal(written[0].expectedSha256, null);
});

test("a changed file is reported with its current content and nothing is overwritten", async () => {
  const { handlers, written } = setup({ stale: true, files: { "/srv/bb/AGENTS.md": "theirs" } });
  const result = await handlers.write({ scope: { kind: "global" }, content: "mine", expectedSha256: "sha:old" });
  assert.equal(result.saved, false);
  assert.equal(result.current.content, "theirs");
  assert.equal(written.length, 0);
});

test("overview lists projects with a folder, by name, with the machine's name", async () => {
  const { handlers } = setup();
  const { projects, limit } = await handlers.overview({});
  assert.deepEqual(projects, [{ id: "p1", name: "Site", path: "/work/site", host: "Air" }]);
  assert.ok(limit > 0);
});
