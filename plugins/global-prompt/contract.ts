// The wire contract between server.ts and the panel. The panel only ever names
// a scope; the server decides which file on which machine that means.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const scopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("global") }),
  z.object({ kind: z.literal("project"), projectId: z.string() }),
]);
export type Scope = z.infer<typeof scopeSchema>;

/** One AGENTS.md as it is on disk. `sha256` is null while the file does not exist yet. */
export const documentSchema = z.object({
  path: z.string(),
  /** The machine the file is on; null for the machine bb itself runs on. */
  host: z.string().nullable(),
  content: z.string(),
  sha256: z.string().nullable(),
});
export type Document = z.infer<typeof documentSchema>;

export const projectSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  host: z.string().nullable(),
});
export type ProjectRow = z.infer<typeof projectSchema>;

/** Large enough for any real instruction file, small enough to keep a system prompt sane. */
export const MAX_CONTENT = 100_000;

export const contract = defineRpcContract({
  overview: {
    input: z.object({}),
    output: z.object({ projects: z.array(projectSchema), limit: z.number() }),
  },
  read: {
    input: z.object({ scope: scopeSchema }),
    output: documentSchema,
  },
  write: {
    input: z.object({
      scope: scopeSchema,
      content: z.string().max(MAX_CONTENT),
      /** The hash this edit started from; null means the file must not exist yet. */
      expectedSha256: z.string().nullable(),
    }),
    output: z.discriminatedUnion("saved", [
      z.object({ saved: z.literal(true), sha256: z.string() }),
      /** The file changed after it was read; nothing was written. */
      z.object({ saved: z.literal(false), current: documentSchema }),
    ]),
  },
});

export type GlobalPromptContract = typeof contract;
