// Every AGENTS.md the panel has opened, keyed by scope, so switching between
// them never throws a draft away.
import { useCallback, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { Document, GlobalPromptContract, Scope } from "../../contract.js";

export interface Entry {
  /** The file as last read or written; null until the first read lands. */
  doc: Document | null;
  draft: string;
  loading: boolean;
  saving: boolean;
  error: string;
  /** The file as it is now, when it changed under the draft. */
  conflict: Document | null;
  savedAt: number | null;
}

const EMPTY: Entry = { doc: null, draft: "", loading: true, saving: false, error: "", conflict: null, savedAt: null };

export const keyOf = (scope: Scope): string => (scope.kind === "global" ? "global" : `project:${scope.projectId}`);
export const isDirty = (entry: Entry | undefined): boolean => !!entry?.doc && entry.draft !== entry.doc.content;
export const errorText = (caught: unknown): string => (caught instanceof Error ? caught.message : String(caught));

export function useDocuments() {
  const rpc = useRpc<GlobalPromptContract>();
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const latest = useRef(entries);
  latest.current = entries;
  const loading = useRef(new Set<string>());

  const patch = useCallback((key: string, change: Partial<Entry> | ((entry: Entry) => Partial<Entry>)) => {
    setEntries((all) => {
      const entry = all[key] ?? EMPTY;
      return { ...all, [key]: { ...entry, ...(typeof change === "function" ? change(entry) : change) } };
    });
  }, []);

  const load = useCallback(async (scope: Scope) => {
    const key = keyOf(scope);
    if (loading.current.has(key) || latest.current[key]?.doc) return;
    loading.current.add(key);
    patch(key, { loading: true, error: "" });
    try {
      const doc = await rpcRef.current.call("read", { scope });
      patch(key, { doc, draft: doc.content, loading: false });
    } catch (caught) {
      patch(key, { loading: false, error: errorText(caught) });
    } finally {
      loading.current.delete(key);
    }
  }, [patch]);

  /** `overwrite` saves over the newer file the last attempt ran into. */
  const save = useCallback(async (scope: Scope, overwrite = false) => {
    const key = keyOf(scope);
    const entry = latest.current[key];
    if (!entry?.doc || entry.saving) return;
    const base = overwrite && entry.conflict ? entry.conflict : entry.doc;
    const content = entry.draft;
    patch(key, { saving: true, error: "" });
    try {
      const result = await rpcRef.current.call("write", { scope, content, expectedSha256: base.sha256 });
      if (result.saved) patch(key, { doc: { ...base, content, sha256: result.sha256 }, conflict: null, saving: false, savedAt: Date.now() });
      else patch(key, { conflict: result.current, saving: false });
    } catch (caught) {
      patch(key, { saving: false, error: errorText(caught) });
    }
  }, [patch]);

  return {
    entries,
    load,
    save,
    edit: (scope: Scope, draft: string) => patch(keyOf(scope), { draft, savedAt: null }),
    revert: (scope: Scope) => patch(keyOf(scope), (entry) => ({ draft: entry.doc?.content ?? "", conflict: null, error: "" })),
    takeTheirs: (scope: Scope) => patch(keyOf(scope), (entry) => ({ doc: entry.conflict, draft: entry.conflict?.content ?? "", conflict: null })),
  };
}

export type Documents = ReturnType<typeof useDocuments>;
