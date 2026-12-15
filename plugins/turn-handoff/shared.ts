import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const handoffRequestSchema = z.object({
  mode: z.enum(["edit", "fork"]),
  threadId: z.string().min(1),
  /** Sequence of the target message (`experimental_messageSeq` for edit, `sourceSeqEnd` for fork). */
  cutoffSeq: z.number().int().nonnegative(),
  archiveOriginal: z.boolean().default(false),
  /** Full NewThreadRequest produced by BB's experimental_NewThreadComposer. */
  newThreadRequest: z.record(z.string(), z.unknown()),
});

export const handoffResponseSchema = z.object({
  newThreadId: z.string(),
});

export const rpcContract = defineRpcContract({
  turn_handoff_execute: {
    input: handoffRequestSchema,
    output: handoffResponseSchema,
  },
});
