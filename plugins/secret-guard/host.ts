// Runs on the thread's machine. Executes one shell command with secrets added
// to its environment and returns bounded output. The server scrubs the output
// before the agent sees it.
import { spawn } from "node:child_process";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract } from "./contract.js";

const MAX_OUTPUT = 64 * 1024;

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    exec: ({ cwd, command, env, timeoutMs }, context) =>
      new Promise((resolve, reject) => {
        const child = spawn("/bin/bash", ["-lc", command], {
          cwd,
          env: { ...process.env, ...env },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        let truncated = false;
        let timedOut = false;
        const take = (current: string, chunk: Buffer) => {
          if (current.length >= MAX_OUTPUT) {
            truncated = true;
            return current;
          }
          const next = current + chunk.toString("utf8");
          if (next.length > MAX_OUTPUT) truncated = true;
          return next.slice(0, MAX_OUTPUT);
        };
        child.stdout.on("data", (c: Buffer) => (stdout = take(stdout, c)));
        child.stderr.on("data", (c: Buffer) => (stderr = take(stderr, c)));
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill("SIGTERM");
          setTimeout(() => child.kill("SIGKILL"), 3_000).unref();
        }, timeoutMs);
        const abort = () => child.kill("SIGTERM");
        context.signal.addEventListener("abort", abort, { once: true });
        child.on("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.on("close", (code, signal) => {
          clearTimeout(timer);
          context.signal.removeEventListener("abort", abort);
          resolve({ exitCode: code, signal, timedOut, stdout, stderr, truncated });
        });
      }),
  },
});
