// Secret Guard: keep secrets out of chat history and out of the AI's context.
//
// - The composer swaps `##value##`, or anything gitleaks recognizes, for a
//   🔒 pill (app.tsx). The value is stored encrypted here; the message keeps
//   only the pill.
// - At send time the pill becomes agent-only text: an excerpt plus the env
//   var name SECRET_<id>. The agent never receives the value.
// - `secret_exec` runs a command on the thread's machine with the referenced
//   secrets in its environment and scrubs them from the output.
// - Secrets belong to one thread. They are wiped when the thread is deleted.
// - A message that still contains a raw `##...##` or a detected secret is
//   rejected before it reaches the thread.
import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { hostContract } from "./contract.js";
import { ENV_NAME_RE, PLUGIN_ID, PROVIDER_ID, RAW_SECRET_RE, envName, excerpt, pillLabel } from "./shared.js";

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
  excerpt: string;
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

// ---------- scrubbing ----------

export function scrub(text: string, values: ReadonlyMap<string, string>): string {
  let out = text;
  for (const [id, value] of values) {
    if (value.length < 4) continue;
    const b64 = Buffer.from(value).toString("base64");
    const forms = new Set([value, b64, b64.replace(/=+$/, ""), encodeURIComponent(value)]);
    for (const form of forms) {
      if (form.length >= 4) out = out.split(form).join(`[hidden ${envName(id)}]`);
    }
  }
  return out;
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

  // Threads that hold a secret. Only they get secret_exec (configure below is
  // synchronous, so this is kept in memory).
  const threadsWithSecrets = new Set<string>();
  for (const s of await all()) if (s.threadId) threadsWithSecrets.add(s.threadId);

  // Pills made in a new-thread composer and never sent expire after a week.
  for (const s of await all()) {
    if (s.threadId === null && Date.now() - s.createdAt > PENDING_TTL_MS) await kv.delete(KV_PREFIX + s.id);
  }

  bb.rpc.register(rpcContract, {
    secret_put: async ({ value, threadId }) => {
      const id = await newId();
      const shown = excerpt(value);
      await save({ id, threadId, excerpt: shown, length: value.length, createdAt: Date.now(), ...encrypt(id, value) });
      if (threadId && !threadsWithSecrets.has(threadId)) {
        threadsWithSecrets.add(threadId);
        // A running agent session keeps the tools it started with. Release an
        // idle thread's runtime so the next message starts a session that has
        // secret_exec. The pill is inserted only after this returns, so the
        // message cannot be sent mid-stop. A busy thread is left alone.
        try {
          const thread = await bb.sdk.threads.get({ threadId });
          if (thread.status === "idle") await bb.sdk.threads.stop({ threadId });
        } catch (error) {
          bb.log.warn(`could not refresh thread ${threadId}: ${String(error)}`);
        }
      }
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
      if (!s) throw new Error("A hidden secret in this message no longer exists. Delete its 🔒 pill and paste the secret again.");
      const name = envName(id);
      return {
        context:
          `[Hidden secret ${name}: ${s.excerpt}, ${s.length} characters.] The user shared a secret that is ` +
          `hidden from you. Never ask for it or try to reveal it. To use it, call the secret_exec tool and ` +
          `reference "$${name}" in the command, for example: curl -H "Authorization: Bearer $${name}" ...`,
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
    if (RAW_SECRET_RE.test(text)) {
      return { action: "reject", message: "Secret Guard: this message has an unhidden ##...## secret, so it was not sent." };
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
        threadsWithSecrets.add(ctx.thread.id);
      }
      else if (s.threadId !== ctx.thread.id) {
        return { action: "reject", message: "Secret Guard: a 🔒 secret in this message belongs to another thread. Paste it again here." };
      }
    }
    return { action: "proceed" };
  });

  bb.events.on("thread.deleted", async ({ thread }) => {
    for (const s of await all()) if (s.threadId === thread.id) await kv.delete(KV_PREFIX + s.id);
    threadsWithSecrets.delete(thread.id);
  });

  const host = bb.hosts.experimental_client({ contract: hostContract });
  const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

  bb.agents.registerTool({
    name: "secret_exec",
    description:
      "Run a shell command in this thread's workspace with hidden secrets available as environment " +
      "variables (SECRET_xxxxxx, named in the user's message). Secret values are removed from the output.",
    instructions:
      "When a user message contains a hidden secret (SECRET_xxxxxx), never ask for its value or try to " +
      "reveal it. Use it only through secret_exec, referencing it as \"$SECRET_xxxxxx\" in double quotes.",
    presentation: { label: { pending: "Running with hidden secrets", completed: "Ran with hidden secrets" } },
    parameters: z.object({
      command: z.string().min(1).max(20_000),
      timeoutSeconds: z.number().int().min(1).max(600).default(120),
    }),
    async execute({ command, timeoutSeconds }, { threadId, signal }) {
      const ids = [...new Set([...command.matchAll(ENV_NAME_RE)].map((m) => m[1]!))];
      if (ids.length === 0) return fail("The command does not reference any SECRET_xxxxxx variable.");
      const values = new Map<string, string>();
      for (const id of ids) {
        const s = await load(id);
        if (!s || s.threadId !== threadId) return fail(`${envName(id)} is not a secret in this thread.`);
        values.set(id, decrypt(s));
      }
      const thread = await bb.sdk.threads.get({ threadId });
      if (!thread.environmentId) return fail("This thread has no workspace yet.");
      const environment = await bb.sdk.environments.get({ environmentId: thread.environmentId });
      if (!environment.path) return fail("This thread's workspace has no folder.");
      const result = await host.call(
        "exec",
        {
          cwd: environment.path,
          command,
          env: Object.fromEntries([...values].map(([id, v]) => [envName(id), v])),
          timeoutMs: timeoutSeconds * 1000,
        },
        { hostId: environment.hostId, signal },
      );
      const body = [
        `exit: ${result.exitCode ?? result.signal}${result.timedOut ? " (timed out)" : ""}`,
        result.stdout && `stdout:\n${result.stdout}`,
        result.stderr && `stderr:\n${result.stderr}`,
        result.truncated ? "(output truncated)" : "",
      ].filter(Boolean).join("\n");
      return { content: [{ type: "text", text: scrub(body, values) }], isError: result.exitCode !== 0 };
    },
  });

  // Offer secret_exec (and its instructions) only where a secret exists.
  bb.agents.configure((context) => ({
    tools: threadsWithSecrets.has(context.thread.id) ? ["secret_exec"] : [],
    skills: [],
  }));

  bb.log.info(`secret-guard loaded (gitleaks: ${gitleaks ?? "off"})`);
}
