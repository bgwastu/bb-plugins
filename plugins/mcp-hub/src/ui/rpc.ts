// The typed facade over `useRpc`. The SDK client exposes one `call(method, …)`;
// this module names each method once so a component cannot typo a method and
// every argument is checked against the contract.
import { useMemo } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { McpContract } from "../../contract.js";

/** The RPC wire is JSON, where `undefined` is not a value: `{ threadId: undefined }` fails input validation. */
function withoutUndefined<T>(input: T): T {
  return JSON.parse(JSON.stringify(input)) as T;
}

export function useApi() {
  const client = useRpc<McpContract>();
  return useMemo(() => {
    const rpc = {
      call: ((method: string, input: unknown) => client.call(method as never, withoutUndefined(input) as never)) as typeof client.call,
    };
    return {
      snapshot: (input: { origin?: string }) => rpc.call("snapshot", input),
      serverCreate: (input: Parameters<typeof rpc.call<"server_create">>[1]) =>
        rpc.call("server_create", input),
      serverUpdate: (input: Parameters<typeof rpc.call<"server_update">>[1]) =>
        rpc.call("server_update", input),
      serverRemove: (input: { id: string }) => rpc.call("server_remove", input),
      serverEnabled: (input: Parameters<typeof rpc.call<"server_enabled">>[1]) => rpc.call("server_enabled", input),
      serverConnect: (input: { id: string; origin?: string }) => rpc.call("server_connect", input),
      refreshTools: (input: { id?: string; origin?: string }) => rpc.call("refresh_tools", input),
      oauthResolve: (input: { state: string }) => rpc.call("oauth_resolve", input),
      oauthComplete: (input: { id: string; code: string; origin?: string }) =>
        rpc.call("oauth_complete", input),
      serverCredentials: (input: { id: string }) => rpc.call("server_credentials", input),
      serverSignOut: (input: { id: string }) => rpc.call("server_sign_out", input),
      serverSetBearer: (input: { id: string; bearer: string; origin?: string }) =>
        rpc.call("server_set_bearer", input),
      hubToken: (input: { rotate: boolean }) => rpc.call("hub_token", input),
      toolEnabled: (input: { names: string[]; enabled: boolean }) => rpc.call("tool_enabled", input),
      toolCall: (input: { serverId: string; tool: string; arguments: Record<string, unknown> }) =>
        rpc.call("tool_call", input),
      calls: (input: { serverId: string; limit: number }) => rpc.call("calls", input),
      restartThread: (input: { threadId: string; interrupt: boolean }) =>
        rpc.call("restart_thread", input),
    };
  }, [client]);
}

export type Api = ReturnType<typeof useApi>;
