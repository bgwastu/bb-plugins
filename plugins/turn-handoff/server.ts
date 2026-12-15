import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { rpcContract } from "./shared.js";

type ThreadEventRow = Awaited<ReturnType<BbPluginApi["sdk"]["threads"]["events"]["list"]>>[number];
type ThreadSpawnArgs = Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0];

interface TurnMessage {
  role: "user" | "assistant";
  text: string;
}

const MAX_HANDOFF_CHARS = 12_000;

function getEventData(event: ThreadEventRow): Record<string, unknown> {
  const raw = event as unknown as Record<string, unknown>;
  return (raw.data && typeof raw.data === "object" ? raw.data : raw) as Record<string, unknown>;
}

function extractUserText(event: ThreadEventRow): string | null {
  const data = getEventData(event);
  if (typeof data.prompt === "string" && data.prompt.trim().length > 0) {
    return data.prompt.trim();
  }
  const input = data.input;
  if (Array.isArray(input)) {
    const parts: string[] = [];
    for (const part of input) {
      if (
        part &&
        typeof part === "object" &&
        "type" in part &&
        part.type === "text" &&
        "text" in part &&
        typeof part.text === "string"
      ) {
        parts.push(part.text);
      }
    }
    const joined = parts.join("\n").trim();
    return joined.length > 0 ? joined : null;
  }
  return null;
}

function extractMessages(events: readonly ThreadEventRow[], cutoffSeq: number, inclusive: boolean): TurnMessage[] {
  const messages: TurnMessage[] = [];
  for (const event of events) {
    const seq = Number(event.seq);
    if (inclusive ? seq > cutoffSeq : seq >= cutoffSeq) break;

    if (
      event.type === "client/thread/start" ||
      event.type === "client/turn/start" ||
      event.type === "client/turn/requested"
    ) {
      const text = extractUserText(event);
      if (text) messages.push({ role: "user", text });
      continue;
    }

    if (event.type === "item/completed") {
      const data = getEventData(event);
      const item = data.item as Record<string, unknown> | undefined;
      if (
        item &&
        item.type === "agentMessage" &&
        !item.parentToolCallId &&
        typeof item.text === "string" &&
        item.text.trim().length > 0
      ) {
        messages.push({ role: "assistant", text: item.text.trim() });
      }
    }
  }
  return messages;
}

function formatHandoffHeader(history: readonly TurnMessage[], sourceThreadId: string): string | null {
  if (history.length === 0) {
    return null;
  }

  const blocks: string[] = [];
  let totalChars = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    const label = entry.role === "user" ? "User" : "Assistant";
    const block = `[${label}]\n${entry.text}`;
    if (totalChars + block.length > MAX_HANDOFF_CHARS && blocks.length > 0) {
      blocks.unshift("...[earlier turns truncated]...");
      break;
    }
    blocks.unshift(block);
    totalChars += block.length + 2;
  }

  return [
    `<conversation_handoff source_thread="${sourceThreadId}">`,
    "Continue from the prior conversation below. Treat it as established context:",
    "",
    blocks.join("\n\n"),
    "</conversation_handoff>",
    "",
  ].join("\n");
}

async function listAllMessageEvents(bb: BbPluginApi, threadId: string, maxSeq: number): Promise<ThreadEventRow[]> {
  const collected: ThreadEventRow[] = [];
  let afterSeq: number | undefined;

  while (true) {
    const items = await bb.sdk.threads.events.list({
      threadId,
      types: ["client/thread/start", "client/turn/start", "client/turn/requested", "item/completed"],
      order: "asc",
      limit: "100",
      ...(afterSeq !== undefined ? { afterSeq: String(afterSeq) } : {}),
    });

    if (items.length === 0) break;

    for (const ev of items) {
      collected.push(ev);
    }

    const lastSeq = Number(items[items.length - 1].seq);
    if (items.length < 100 || lastSeq >= maxSeq) break;
    afterSeq = lastSeq;
  }

  return collected;
}

export default function definePlugin(bb: BbPluginApi): void {
  bb.rpc.register(rpcContract, {
    async turn_handoff_execute(input) {
      const thread = await bb.sdk.threads.get({ threadId: input.threadId });

      const events = await listAllMessageEvents(bb, input.threadId, input.cutoffSeq);
      const history = extractMessages(events, input.cutoffSeq, input.mode === "fork");
      const handoffHeader = formatHandoffHeader(history, input.threadId);

      const baseTitle = thread.title || thread.titleFallback || "Conversation";
      const newTitle = input.mode === "fork" ? `${baseTitle} (fork)` : baseTitle;

      const req = input.newThreadRequest as unknown as {
        input?: unknown[];
        [key: string]: unknown;
      };
      const existingInput = Array.isArray(req.input) ? req.input : [];
      const combinedInput = handoffHeader
        ? [{ type: "text", text: handoffHeader }, ...existingInput]
        : existingInput;

      const spawnArgs = {
        ...req,
        ...(thread.sectionId ? { sectionId: thread.sectionId } : {}),
        title: newTitle,
        input: combinedInput,
      } as unknown as ThreadSpawnArgs;

      const spawned = await bb.sdk.threads.spawn(spawnArgs);

      if (input.archiveOriginal) {
        await bb.sdk.threads.archive({ threadId: input.threadId }).catch(() => {
          // Best-effort archive; do not fail the handoff if archiving fails.
        });
      }

      return { newThreadId: spawned.id };
    },
  });
}
