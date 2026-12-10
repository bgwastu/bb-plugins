// Host RPC contract shared by server.ts (caller) and host.ts (implementation).
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const hostContract = defineRpcContract({
  exec: {
    input: z
      .object({
        cwd: z.string().min(1),
        command: z.string().min(1).max(20_000),
        // Secret values travel server -> daemon -> host worker only; never logged.
        env: z.record(z.string(), z.string()),
        timeoutMs: z.number().int().min(1_000).max(600_000),
      })
      .strict(),
    output: z
      .object({
        exitCode: z.number().int().nullable(),
        signal: z.string().nullable(),
        timedOut: z.boolean(),
        stdout: z.string(),
        stderr: z.string(),
        truncated: z.boolean(),
      })
      .strict(),
  },
});
