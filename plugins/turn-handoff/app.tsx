import React, { useEffect, useState } from "react";
import {
  definePluginApp,
  experimental_MESSAGE_ACTION_GROUPS,
  experimental_NewThreadComposer,
  experimental_useProviders,
  experimental_useThread,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { rpcContract } from "./shared.js";

interface PendingHandoffModal {
  mode: "edit" | "fork";
  threadId: string;
  projectId: string;
  providerId: string;
  environmentId: string | null;
  cutoffSeq: number;
  initialPrompt: string;
  navigateToThread: (threadId: string) => void;
}

interface ThreadActionData {
  hasNativeRewind: boolean;
  projectId: string;
  providerId: string;
  environmentId: string | null;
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

const NewThreadComposer = experimental_NewThreadComposer;

export default definePluginApp((app) => {
  function useThreadActionData(threadId: string): ThreadActionData {
    const threadState = experimental_useThread(threadId);
    const providersState = experimental_useProviders();

    if (threadState.status !== "ready" || providersState.status !== "ready") {
      return {
        hasNativeRewind: true,
        projectId: "",
        providerId: "",
        environmentId: null,
      };
    }

    const provider = providersState.providers.find((p) => p.id === threadState.thread.providerId);
    return {
      hasNativeRewind: provider?.capabilities?.supportsSessionRewind === true,
      projectId: threadState.thread.projectId,
      providerId: threadState.thread.providerId,
      environmentId: threadState.thread.environmentId,
    };
  }

  // Edit (Pencil) on settled user messages — hidden when provider natively supports session rewind.
  app.slots.messageAction({
    id: "turn-handoff-edit",
    title: "Edit & handoff to new thread",
    icon: "Edit",
    experimental_surfaces: ["thread-view"],
    experimental_placement: "inline",
    experimental_group: experimental_MESSAGE_ACTION_GROUPS.edit,
    experimental_order: 1,
    experimental_useData({ threadId }) {
      return useThreadActionData(threadId);
    },
    experimental_item({ message, data, navigate }) {
      if (data.hasNativeRewind) return null;
      if (message.role !== "user" || !message.experimental_settled) return null;

      return {
        label: "Edit",
        icon: "Edit",
        run() {
          openModal({
            mode: "edit",
            threadId: message.threadId,
            projectId: data.projectId,
            providerId: data.providerId,
            environmentId: data.environmentId,
            cutoffSeq: message.experimental_messageSeq,
            initialPrompt: message.text,
            navigateToThread: (id) => navigate.toThread(id),
          });
        },
      };
    },
  });

  // Hard edit (in overflow menu) on settled user messages for providers that have native rewind.
  app.slots.messageAction({
    id: "turn-handoff-hard-edit",
    title: "Hard edit",
    icon: "Edit",
    experimental_surfaces: ["thread-view"],
    experimental_placement: "menu",
    experimental_group: experimental_MESSAGE_ACTION_GROUPS.edit,
    experimental_order: 20,
    experimental_useData({ threadId }) {
      return useThreadActionData(threadId);
    },
    experimental_item({ message, data, navigate }) {
      if (!data.hasNativeRewind) return null;
      if (message.role !== "user" || !message.experimental_settled) return null;

      return {
        label: "Hard edit",
        icon: "Edit",
        run() {
          openModal({
            mode: "edit",
            threadId: message.threadId,
            projectId: data.projectId,
            providerId: data.providerId,
            environmentId: data.environmentId,
            cutoffSeq: message.experimental_messageSeq,
            initialPrompt: message.text,
            navigateToThread: (id) => navigate.toThread(id),
          });
        },
      };
    },
  });

  // Fork (Fork) on settled messages — hidden when provider natively supports session rewind.
  app.slots.messageAction({
    id: "turn-handoff-fork",
    title: "Fork from here into new thread",
    icon: "Fork",
    experimental_surfaces: ["thread-view"],
    experimental_placement: "inline",
    experimental_group: experimental_MESSAGE_ACTION_GROUPS.branch,
    experimental_order: 1,
    experimental_useData({ threadId }) {
      return useThreadActionData(threadId);
    },
    experimental_item({ message, data, navigate }) {
      if (data.hasNativeRewind) return null;
      if (!message.experimental_settled) return null;

      return {
        label: "Fork from here",
        icon: "Fork",
        run() {
          openModal({
            mode: "fork",
            threadId: message.threadId,
            projectId: data.projectId,
            providerId: data.providerId,
            environmentId: data.environmentId,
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
      const [archiveOriginal, setArchiveOriginal] = useState(false);
      const [focusRequest, setFocusRequest] = useState(0);
      const [submitting, setSubmitting] = useState(false);
      const [error, setError] = useState<string | null>(null);

      useEffect(() => {
        const listener: ModalListener = (next) => {
          setModal(next);
          if (next) {
            setArchiveOriginal(next.mode === "edit");
            setFocusRequest((c) => c + 1);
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
          if (e.key === "Escape" && !e.defaultPrevented && !submitting) {
            openModal(null);
          }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
      }, [modal, submitting]);

      if (!modal) return null;

      const isEdit = modal.mode === "edit";

      return (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 40,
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
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: "720px",
              borderRadius: "12px",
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
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" }}>
              <div>
                <div style={{ fontSize: "15px", fontWeight: 600 }}>
                  {isEdit ? "Edit & Handoff to New Thread" : "Fork from Here into New Thread"}
                </div>
                <div style={{ fontSize: "12px", opacity: 0.75, marginTop: "2px" }}>
                  {isEdit
                    ? "Carries context up to before this message into a new thread with your edited prompt."
                    : "Carries context up to this message into a new thread."}
                </div>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={() => openModal(null)}
                style={{
                  padding: "4px 10px",
                  borderRadius: "6px",
                  border: "1px solid var(--border, rgba(255,255,255,0.18))",
                  backgroundColor: "transparent",
                  color: "inherit",
                  cursor: "pointer",
                  fontSize: "12px",
                }}
              >
                Close
              </button>
            </div>

            <NewThreadComposer
              defaultProjectId={modal.projectId || undefined}
              defaultProviderId={modal.providerId || undefined}
              defaultEnvironment={
                modal.environmentId ? { type: "reuse", environmentId: modal.environmentId } : undefined
              }
              initialPrompt={modal.initialPrompt}
              placeholder={isEdit ? "Edit your message..." : "Follow-up prompt for the forked thread..."}
              draftKey={`turn-handoff:${modal.mode}:${modal.threadId}:${modal.cutoffSeq}`}
              focusRequest={focusRequest}
              layout="document"
              onSubmit={async (request) => {
                setSubmitting(true);
                setError(null);
                try {
                  const result = await rpc.call("turn_handoff_execute", {
                    mode: modal.mode,
                    threadId: modal.threadId,
                    cutoffSeq: modal.cutoffSeq,
                    archiveOriginal,
                    newThreadRequest: request as unknown as Record<string, unknown>,
                  });
                  const nav = modal.navigateToThread;
                  openModal(null);
                  nav(result.newThreadId);
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err));
                  setSubmitting(false);
                  throw err;
                }
              }}
            />

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" }}>
              <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={archiveOriginal}
                  onChange={(e) => setArchiveOriginal(e.target.checked)}
                  disabled={submitting}
                />
                Archive original thread after handoff
              </label>
              {error && <div style={{ fontSize: "12px", color: "#ef4444" }}>{error}</div>}
            </div>
          </div>
        </div>
      );
    },
  });
});
