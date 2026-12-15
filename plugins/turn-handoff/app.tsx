import React, { useEffect, useState } from "react";
import {
  definePluginApp,
  experimental_MESSAGE_ACTION_GROUPS,
  experimental_useProviders,
  experimental_useThread,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { rpcContract } from "./shared.js";

interface PendingHandoffModal {
  mode: "edit" | "fork";
  threadId: string;
  cutoffSeq: number;
  initialPrompt: string;
  navigateToThread: (threadId: string) => void;
}

type ModalListener = (modal: PendingHandoffModal | null) => void;

let currentModal: PendingHandoffModal | null = null;
const listeners = new Set<ModalListener>();

function openModal(modal: PendingHandoffModal | null): void {
  currentModal = modal;
  for (const listener of listeners) {
    listener(modal);
  }
}

export default definePluginApp((app) => {
  function useProviderSupportsNativeRewind(threadId: string): boolean {
    const threadState = experimental_useThread(threadId);
    const providersState = experimental_useProviders();

    if (threadState.status !== "ready" || providersState.status !== "ready") {
      // Wait until metadata resolves before deciding; hide while loading to avoid flicker.
      return true;
    }

    const provider = providersState.providers.find((p) => p.id === threadState.thread.providerId);
    return provider?.capabilities?.supportsSessionRewind === true;
  }

  // Edit (Pencil) on settled user messages — hidden when provider natively supports session rewind.
  app.slots.messageAction({
    id: "turn-handoff-edit",
    title: "Edit & handoff to new thread",
    icon: "turn-handoff/pencil",
    experimental_surfaces: ["thread-view"],
    experimental_placement: "inline",
    experimental_group: experimental_MESSAGE_ACTION_GROUPS.edit,
    experimental_order: 1,
    experimental_useData({ threadId }) {
      return useProviderSupportsNativeRewind(threadId);
    },
    experimental_item({ message, data: hasNativeRewind, navigate }) {
      if (hasNativeRewind) return null;
      if (message.role !== "user" || !message.experimental_settled) return null;

      return {
        label: "Edit",
        icon: "turn-handoff/pencil",
        run() {
          openModal({
            mode: "edit",
            threadId: message.threadId,
            cutoffSeq: message.experimental_messageSeq,
            initialPrompt: message.text,
            navigateToThread: (id) => navigate.toThread(id),
          });
        },
      };
    },
  });

  // Fork (GitFork) on settled messages — hidden when provider natively supports session rewind.
  app.slots.messageAction({
    id: "turn-handoff-fork",
    title: "Fork from here into new thread",
    icon: "turn-handoff/fork",
    experimental_surfaces: ["thread-view"],
    experimental_placement: "inline",
    experimental_group: experimental_MESSAGE_ACTION_GROUPS.branch,
    experimental_order: 1,
    experimental_useData({ threadId }) {
      return useProviderSupportsNativeRewind(threadId);
    },
    experimental_item({ message, data: hasNativeRewind, navigate }) {
      if (hasNativeRewind) return null;
      if (!message.experimental_settled) return null;

      return {
        label: "Fork from here",
        icon: "turn-handoff/fork",
        run() {
          openModal({
            mode: "fork",
            threadId: message.threadId,
            cutoffSeq: message.sourceSeqEnd,
            initialPrompt: "Continue from this point.",
            navigateToThread: (id) => navigate.toThread(id),
          });
        },
      };
    },
  });

  app.slots.experimental_appOverlay({
    id: "turn-handoff-modal",
    component: function TurnHandoffOverlay() {
      const rpc = useRpc<typeof rpcContract>();
      const [modal, setModal] = useState<PendingHandoffModal | null>(currentModal);
      const [prompt, setPrompt] = useState("");
      const [archiveOriginal, setArchiveOriginal] = useState(false);
      const [submitting, setSubmitting] = useState(false);
      const [error, setError] = useState<string | null>(null);

      useEffect(() => {
        const listener: ModalListener = (next) => {
          setModal(next);
          if (next) {
            setPrompt(next.initialPrompt);
            setArchiveOriginal(next.mode === "edit");
            setSubmitting(false);
            setError(null);
          }
        };
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      }, []);

      useEffect(() => {
        if (!modal) return;
        const onKeyDown = (e: KeyboardEvent) => {
          if (e.key === "Escape" && !submitting) {
            openModal(null);
          }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
      }, [modal, submitting]);

      if (!modal) return null;

      const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = prompt.trim();
        if (!trimmed || submitting) return;

        setSubmitting(true);
        setError(null);
        try {
          const result = await rpc.call("turn_handoff_execute", {
            mode: modal.mode,
            threadId: modal.threadId,
            cutoffSeq: modal.cutoffSeq,
            prompt: trimmed,
            archiveOriginal,
          });
          const nav = modal.navigateToThread;
          openModal(null);
          nav(result.newThreadId);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
          setSubmitting(false);
        }
      };

      const isEdit = modal.mode === "edit";

      return (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 9999,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: "rgba(0, 0, 0, 0.55)",
            padding: "16px",
          }}
          onClick={() => {
            if (!submitting) openModal(null);
          }}
        >
          <form
            onSubmit={handleSubmit}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: "560px",
              borderRadius: "10px",
              border: "1px solid var(--border, rgba(255,255,255,0.14))",
              backgroundColor: "var(--background, #18181b)",
              color: "var(--foreground, #f4f4f5)",
              padding: "16px",
              boxShadow: "0 20px 48px rgba(0, 0, 0, 0.45)",
              display: "flex",
              flexDirection: "column",
              gap: "12px",
            }}
          >
            <div style={{ fontSize: "15px", fontWeight: 600 }}>
              {isEdit ? "Edit & Handoff to New Thread" : "Fork from Here into New Thread"}
            </div>
            <div style={{ fontSize: "12px", opacity: 0.75 }}>
              {isEdit
                ? "Starts a new thread with conversation context up to before this message and sends your edited prompt."
                : "Starts a new thread with conversation context up to this message."}
            </div>

            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={6}
              autoFocus
              disabled={submitting}
              placeholder={isEdit ? "Edit your message..." : "Follow-up prompt for the forked thread..."}
              style={{
                width: "100%",
                resize: "vertical",
                borderRadius: "6px",
                border: "1px solid var(--border, rgba(255,255,255,0.18))",
                backgroundColor: "var(--muted, rgba(255,255,255,0.05))",
                color: "inherit",
                padding: "10px",
                fontSize: "13px",
                fontFamily: "inherit",
                boxSizing: "border-box",
              }}
            />

            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={archiveOriginal}
                onChange={(e) => setArchiveOriginal(e.target.checked)}
                disabled={submitting}
              />
              Archive original thread
            </label>

            {error && (
              <div style={{ fontSize: "12px", color: "#ef4444" }}>
                {error}
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "4px" }}>
              <button
                type="button"
                disabled={submitting}
                onClick={() => openModal(null)}
                style={{
                  padding: "6px 12px",
                  borderRadius: "6px",
                  border: "1px solid var(--border, rgba(255,255,255,0.18))",
                  backgroundColor: "transparent",
                  color: "inherit",
                  cursor: "pointer",
                  fontSize: "13px",
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || prompt.trim().length === 0}
                style={{
                  padding: "6px 14px",
                  borderRadius: "6px",
                  border: "none",
                  backgroundColor: "var(--primary, #3b82f6)",
                  color: "var(--primary-foreground, #ffffff)",
                  cursor: submitting ? "wait" : "pointer",
                  fontSize: "13px",
                  fontWeight: 500,
                }}
              >
                {submitting ? "Creating..." : isEdit ? "Edit & Handoff" : "Fork Thread"}
              </button>
            </div>
          </form>
        </div>
      );
    },
  });
});
