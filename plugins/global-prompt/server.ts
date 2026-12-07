// bb itself appends two files to the system prompt of every agent session:
// <dataDir>/AGENTS.md (all projects) and <project>/.bb/AGENTS.md (that project,
// after the global one). This plugin is the editor for those files; the
// injection is bb's, so the plugin registers nothing with the agents.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { contract, MAX_CONTENT, type Document, type Scope } from "./contract.js";

interface Place {
  hostId: string | undefined;
  host: string | null;
  rootPath: string;
  path: string;
}

/** Joins onto a path from any machine, keeping the separator that path already uses. */
function child(root: string, ...names: string[]): string {
  const separator = root.includes("\\") ? "\\" : "/";
  return [root.replace(/[\\/]+$/, ""), ...names].join(separator);
}

/** A missing file is an empty draft, not a failure. */
function isMissing(error: unknown): boolean {
  const { status, code } = error as { status?: unknown; code?: unknown };
  return status === 404 || code === "ENOENT";
}

export default function definePlugin(bb: BbPluginApi): void {
  async function hostNames(): Promise<Map<string, string>> {
    try {
      return new Map((await bb.sdk.hosts.list()).map((host) => [host.id, host.name]));
    } catch {
      return new Map();
    }
  }

  async function place(scope: Scope): Promise<Place> {
    if (scope.kind === "global") {
      const root = bb.server.experimental_dataDir;
      return { hostId: undefined, host: null, rootPath: root, path: child(root, "AGENTS.md") };
    }
    const project = await bb.sdk.projects.get({ projectId: scope.projectId });
    const source = project.sources.find((candidate) => candidate.isDefault) ?? project.sources[0];
    if (!source) throw new Error(`"${project.name}" has no folder on a connected machine.`);
    const host = (await hostNames()).get(source.hostId) ?? null;
    return { hostId: source.hostId, host, rootPath: source.path, path: child(source.path, ".bb", "AGENTS.md") };
  }

  async function load(where: Place): Promise<Document> {
    const { host, path } = where;
    try {
      const file = await bb.sdk.files.read({ hostId: where.hostId, path, rootPath: where.rootPath });
      const content = file.contentEncoding === "base64" ? Buffer.from(file.content, "base64").toString("utf8") : file.content;
      return { path, host, content, sha256: file.sha256 };
    } catch (error) {
      if (isMissing(error)) return { path, host, content: "", sha256: null };
      throw error;
    }
  }

  bb.rpc.register(contract, {
    overview: async () => {
      const [projects, hosts] = await Promise.all([bb.sdk.projects.list({ includePersonal: true }), hostNames()]);
      const rows = projects.flatMap((project) => {
        const source = project.sources.find((candidate) => candidate.isDefault) ?? project.sources[0];
        return source ? [{ id: project.id, name: project.name, path: source.path, host: hosts.get(source.hostId) ?? null }] : [];
      });
      return { projects: rows.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })), limit: MAX_CONTENT };
    },

    read: async ({ scope }) => load(await place(scope)),

    write: async ({ scope, content, expectedSha256 }) => {
      if (content.length > MAX_CONTENT) throw new Error(`Instructions are limited to ${MAX_CONTENT} characters.`);
      const where = await place(scope);
      const result = await bb.sdk.files.write({
        hostId: where.hostId,
        path: where.path,
        rootPath: where.rootPath,
        content,
        createParents: true,
        expectedSha256,
      });
      if (result.outcome === "written") return { saved: true as const, sha256: result.sha256 };
      return { saved: false as const, current: await load(where) };
    },
  });
}
