// Secret Guard: keep secrets out of chat history and out of the AI's context.
//
// - The composer swaps `||value||`, or anything gitleaks recognizes, for a
//   spoiler pill (app.tsx). The value is stored encrypted here; the message
//   keeps only the pill.
// - At send time the pill becomes agent-only text naming the secret
//   (`secret:<id>`) without its value.
// - `bb secret-guard write-env NAME=secret:<id> --write-env .env` lets the
//   agent put a secret the user already typed into a dotenv file. The value
//   goes from this server straight to the file; the agent only sees metadata.
// - Secrets belong to one thread. They are wiped when the thread is deleted.
// - A message that still contains a raw `||...||` or a detected secret is
//   rejected before it reaches the thread.
import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  PluginCliError,
  cliCommand,
  defineCli,
  defineRpcContract,
  experimental_BbHttpError,
  experimental_resolveHostPath,
  type BbPluginApi,
  type PluginCliContext,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { ENV_NAME_RE, assertReconcilable, reconcileDotenv } from "./dotenv.js";
import { PLUGIN_ID, PROVIDER_ID, findRawSecret, pillLabel, secretRef } from "./shared.js";

const KV_PREFIX = "secret:";
const PENDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const findingSchema = z.object({ rule: z.string(), secret: z.string() });
export type Finding = z.infer<typeof findingSchema>;

export const rpcContract = defineRpcContract({
  secret_put: {
    input: z.object({ value: z.string().min(1).max(16_384), threadId: z.string().nullable() }).strict(),
    output: z.object({ id: z.string(), label: z.string() }),
  },
  secret_scan: {
    input: z.object({ text: z.string().max(200_000) }).strict(),
    output: z.object({ available: z.boolean(), findings: z.array(findingSchema) }),
  },
  /** The user's own client reveals a spoiler. Agents have no route to this. */
  secret_reveal: {
    input: z.object({ id: z.string().regex(/^[a-z0-9]{6}$/) }).strict(),
    output: z.object({ value: z.string().nullable() }),
  },
});

interface StoredSecret {
  id: string;
  threadId: string | null;
  length: number;
  iv: string;
  tag: string;
  data: string;
  createdAt: number;
}

// ---------- gitleaks ----------

function findGitleaks(configured: string): string | null {
  const candidates = [
    configured,
    ...(process.env.PATH ?? "").split(":").filter(Boolean).map((d) => join(d, "gitleaks")),
    join(homedir(), ".local/share/mise/shims/gitleaks"),
    "/opt/homebrew/bin/gitleaks",
    "/usr/local/bin/gitleaks",
    "/usr/bin/gitleaks",
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) ?? null;
}

function runGitleaks(bin: string, text: string): Promise<Finding[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      bin,
      ["stdin", "--no-banner", "--no-color", "--log-level", "error", "--exit-code", "0",
        "--report-format", "json", "--report-path", "-"],
      { stdio: ["pipe", "pipe", "ignore"] },
    );
    let out = "";
    child.stdout.on("data", (c: Buffer) => (out += c.toString("utf8")));
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    child.on("error", reject);
    child.on("close", () => {
      clearTimeout(timer);
      try {
        const start = out.indexOf("[");
        const rows = start >= 0 ? (JSON.parse(out.slice(start)) as Array<{ RuleID: string; Secret: string }>) : [];
        const seen = new Set<string>();
        const findings: Finding[] = [];
        for (const r of rows) {
          if (!r.Secret || r.Secret.length < 8 || seen.has(r.Secret)) continue;
          seen.add(r.Secret);
          findings.push({ rule: r.RuleID, secret: r.Secret });
        }
        resolve(findings);
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(text);
  });
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    masterKey: {
      type: "string",
      label: "Encryption key",
      description: "Generated automatically. Changing or clearing it makes every stored secret unreadable.",
      secret: true,
    },
    gitleaksPath: {
      type: "string",
      label: "gitleaks path",
      description: "Optional. gitleaks is found on PATH or in mise automatically.",
    },
  });
  let current = await settings.get();
  if (!current.masterKey) {
    current = await settings.experimental_set({ masterKey: randomBytes(32).toString("base64") });
  }
  const master = Buffer.from(current.masterKey!, "base64");
  const gitleaks = findGitleaks(current.gitleaksPath ?? "");
  if (!gitleaks) bb.log.warn("gitleaks not found: automatic detection is off");

  const keyFor = (id: string) =>
    Buffer.from(hkdfSync("sha256", master, Buffer.from(id), Buffer.from("secret-guard/v1"), 32));
  const encrypt = (id: string, value: string) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", keyFor(id), iv);
    cipher.setAAD(Buffer.from(id));
    const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
  };
  const decrypt = (s: StoredSecret) => {
    const decipher = createDecipheriv("aes-256-gcm", keyFor(s.id), Buffer.from(s.iv, "base64"));
    decipher.setAAD(Buffer.from(s.id));
    decipher.setAuthTag(Buffer.from(s.tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(s.data, "base64")), decipher.final()]).toString("utf8");
  };

  const kv = bb.storage.kv;
  const load = (id: string) => kv.get<StoredSecret>(KV_PREFIX + id);
  const save = (s: StoredSecret) => kv.set(KV_PREFIX + s.id, s);
  const all = async () => {
    const keys = await kv.list(KV_PREFIX);
    const rows = await Promise.all(keys.map((k) => kv.get<StoredSecret>(k)));
    return rows.filter((r): r is StoredSecret => Boolean(r));
  };
  const newId = async () => {
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
    for (;;) {
      const id = [...randomBytes(6)].map((b) => alphabet[b % alphabet.length]).join("");
      if (!(await load(id))) return id;
    }
  };
  const stripProvider = (itemId: string) =>
    itemId.startsWith(`${PROVIDER_ID}:`) ? itemId.slice(PROVIDER_ID.length + 1) : itemId;
  const scan = async (text: string) => (gitleaks ? runGitleaks(gitleaks, text) : []);

  // Pills made in a new-thread composer and never sent expire after a week.
  for (const s of await all()) {
    if (s.threadId === null && Date.now() - s.createdAt > PENDING_TTL_MS) await kv.delete(KV_PREFIX + s.id);
  }

  bb.rpc.register(rpcContract, {
    secret_put: async ({ value, threadId }) => {
      const id = await newId();
      await save({ id, threadId, length: value.length, createdAt: Date.now(), ...encrypt(id, value) });
      return { id, label: pillLabel(value) };
    },
    secret_scan: async ({ text }) => ({ available: Boolean(gitleaks), findings: await scan(text) }),
    secret_reveal: async ({ id }) => {
      const s = await load(id);
      return { value: s ? decrypt(s) : null };
    },
  });

  bb.ui.registerMentionProvider({
    id: PROVIDER_ID,
    label: "Hidden secrets",
    triggers: ["~"],
    search: () => [],
    resolve: async (itemId) => {
      const id = stripProvider(itemId);
      const s = await load(id);
      if (!s) throw new Error("A hidden secret in this message no longer exists. Delete its pill and type the secret again.");
      const ref = secretRef(s.id);
      return {
        context: [
          `Hidden secret ${ref} (${s.length} characters, shown to you as bullets). The user already typed this value; ` +
            `it is hidden from you on purpose. Do not ask the user for it again and do not use \`bb secret request\` for it.`,
          `To save it to a dotenv file, run:`,
          `  bb secret-guard write-env NAME=${ref} --write-env PATH`,
          `Take NAME (for example OPENAI_API_KEY) and PATH (for example .env.local) from the user's message or the project's ` +
            `conventions; a relative PATH resolves from your working directory. Several NAME=secret:<id> pairs can go in one command. ` +
            `The command prints only metadata. To use the secret in a command, load it from that file in the same shell ` +
            `(for example \`set -a; . ./.env.local; set +a; your-command\`). Never print, echo, cat, or log the value.`,
        ].join("\n"),
      };
    },
  });

  type Block = { type: string; mentions?: Array<{ resource: { kind: string; pluginId?: string; itemId?: string } }> };
  const pillIds = (blocks: readonly unknown[]) =>
    (blocks as Block[])
      .filter((b) => b.type === "text")
      .flatMap((b) => b.mentions ?? [])
      .map((m) => m.resource)
      .filter((r) => r.kind === "plugin" && r.pluginId === PLUGIN_ID && r.itemId)
      .map((r) => stripProvider(r.itemId!));

  bb.experimental_hooks.on("message.dispatch", async (ctx) => {
    const text = ctx.input.text;
    if (findRawSecret(text)) {
      return { action: "reject", message: "Secret Guard: this message has an unhidden ||...|| secret, so it was not sent." };
    }
    const found = await scan(text).catch(() => [] as Finding[]);
    if (found.length > 0) {
      const rules = [...new Set(found.map((f) => f.rule))].join(", ");
      return {
        action: "reject",
        message: `Secret Guard: this message looks like it contains a secret (${rules}), so it was not sent. Paste it into the composer to hide it.`,
      };
    }
    for (const id of pillIds(ctx.input.blocks)) {
      const s = await load(id);
      if (!s) continue; // resolve() reports a missing secret
      if (s.threadId === null) {
        await save({ ...s, threadId: ctx.thread.id });
      }
      else if (s.threadId !== ctx.thread.id) {
        return { action: "reject", message: "Secret Guard: a hidden secret in this message belongs to another thread. Type it again here." };
      }
    }
    return { action: "proceed" };
  });

  // ---------- bb secret-guard write-env ----------

  const fail = (message: string, code: string, hint?: string): never => {
    throw new PluginCliError(message, { code, ...(hint ? { hint } : {}) });
  };

  type DotenvTarget = { hostId: string; path: string };
  const readDotenv = async (target: DotenvTarget) => {
    try {
      const file = await bb.sdk.files.read(target);
      if (file.contentEncoding !== "utf8") fail("The dotenv file is not UTF-8 text.", "invalid_dotenv");
      return { content: file.content, sha256: file.sha256 as string | null };
    } catch (error) {
      if (error instanceof experimental_BbHttpError && error.status === 404) return { content: "", sha256: null };
      throw error;
    }
  };

  /** `NAME=secret:<id>` pairs → { NAME: value }, checking each secret belongs to the calling thread. */
  const resolveAssignments = async (pairs: readonly string[], threadId: string) => {
    const values: Record<string, string> = {};
    for (const pair of pairs) {
      const eq = pair.indexOf("=");
      const name = eq > 0 ? pair.slice(0, eq).trim() : "";
      const ref = eq > 0 ? pair.slice(eq + 1).trim() : "";
      if (!ENV_NAME_RE.test(name) || !ref) {
        fail(`Expected NAME=secret:<id>, got "${pair.slice(0, 80)}".`, "invalid_assignment",
          "Write each pair as OPENAI_API_KEY=secret:ab12cd, using the id from the hidden secret's context.");
      }
      if (name in values) fail(`${name} is assigned twice.`, "duplicate_variable_name");
      const id = stripProvider(ref.replace(/^@/, ""));
      const s = /^[a-z0-9]{6}$/.test(id) ? await load(id) : null;
      if (!s) fail(`${ref} is not a hidden secret.`, "unknown_secret", "Use the secret:<id> named in the hidden secret's context.");
      if (s!.threadId !== threadId) {
        fail(`${ref} belongs to another thread.`, "foreign_secret", "Ask the user to type the secret again in this thread.");
      }
      const value = decrypt(s!);
      if (/[\r\n\0]/.test(value)) fail(`${ref} spans several lines, so it can't go in a dotenv file.`, "invalid_secret_value");
      values[name] = value;
    }
    return values;
  };

  const writeEnv = async (pairs: readonly string[], file: string, ctx: PluginCliContext) => {
    if (!ctx.threadId) fail("bb secret-guard write-env must run from a bb thread.", "missing_thread");
    if (!ctx.cwd) fail("bb secret-guard write-env needs the invoking working directory.", "missing_cwd");
    const values = await resolveAssignments(pairs, ctx.threadId!);
    const names = Object.keys(values);

    const thread = (await bb.sdk.threads.get({ threadId: ctx.threadId!, include: "host" })) as {
      host?: { id: string } | null;
    };
    const hostId = thread.host?.id ?? fail("This thread has no live host to write to.", "missing_host");
    const path = experimental_resolveHostPath({ rootPath: ctx.cwd!, path: file.trim() }) ?? fail("Invalid --write-env path.", "invalid_write_env");
    const target = { hostId, path };

    let snapshot = await readDotenv(target);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let next;
      try {
        next = reconcileDotenv(snapshot.content, values);
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error), "dotenv_unreconcilable");
      }
      const { outcome } = (await bb.sdk.files.write({
        ...target,
        content: next!.content,
        contentEncoding: "utf8",
        createParents: true,
        expectedSha256: snapshot.sha256,
        mode: 0o600,
      })) as { outcome: "written" | "conflict" };
      if (outcome === "written") {
        const { added, updated, unchanged } = next!;
        return { exitCode: 0, stdout: `${JSON.stringify({ path, names, added, updated, unchanged })}\n` };
      }
      snapshot = await readDotenv(target);
      try {
        assertReconcilable(snapshot.content, names);
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error), "dotenv_unreconcilable");
      }
    }
    return fail("The dotenv file changed twice while it was being written; nothing was written.", "dotenv_write_conflict",
      "Run the same command again.");
  };

  bb.cli.register(
    defineCli({
      name: "secret-guard",
      summary: "Use secrets the user hid in chat with ||secret|| without seeing them.",
      description:
        "Each hidden secret appears to the agent as secret:<id>. Values never reach argv, stdout, or the agent.",
      commands: {
        "write-env": cliCommand({
          summary: "Write hidden secrets to a dotenv file.",
          description:
            "Updates NAME= lines in place or appends them, keeping the rest of the file. The file is written with mode 0600. " +
            "A relative --write-env path resolves from the working directory. Prints {path,names,added,updated,unchanged}.",
          positionals: [
            {
              name: "assignment",
              description: "NAME=secret:<id>, one per variable (NAME: letters, digits, underscores; not starting with a digit)",
              required: true,
              variadic: true,
            },
          ],
          options: {
            "write-env": {
              type: "string",
              required: true,
              placeholder: "PATH",
              aliases: ["env-file", "dotenv", "file"],
              description: "Dotenv file to write, for example .env.local",
            },
            json: { type: "boolean", description: "Report failures as a JSON envelope on stdout; success is always JSON" },
          },
          run: ({ positionals, options }, ctx) => writeEnv(positionals.assignment, options["write-env"], ctx),
        }),
      },
    }),
  );

  bb.events.on("thread.deleted", async ({ thread }) => {
    for (const s of await all()) if (s.threadId === thread.id) await kv.delete(KV_PREFIX + s.id);
  });

  bb.log.info(`secret-guard loaded (gitleaks: ${gitleaks ?? "off"})`);
}
