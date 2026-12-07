import type { KeyboardEvent } from "react";
import type { Scope } from "../../contract.js";
import { isDirty, keyOf, type Documents } from "./documents.js";
import { AlertIcon, CheckIcon, ghostButton, outlineButton, primaryButton, SpinnerIcon } from "./kit.js";

const SAVE_HINT = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘S" : "Ctrl S";

const COPY = {
  global: {
    about: "Added to the system prompt of every agent, on every machine and in every project.",
    hint: "For example:\n- Answer in the language the user writes in.\n- Prefer small changes that are easy to review.\n- Ask before deleting files.",
  },
  project: {
    about: "Added after the global instructions, for agents working in this project only.",
    hint: "How to build and test this project, the conventions to follow, what to leave alone.",
  },
};

function Pill({ tone, children }: { tone: "muted" | "amber" | "green"; children: React.ReactNode }) {
  const color = {
    muted: "border-input text-muted-foreground",
    amber: "border-amber-500/40 text-amber-700 dark:text-amber-400",
    green: "border-emerald-500/40 text-emerald-700 dark:text-emerald-400",
  }[tone];
  return <span className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 text-[11px] font-medium leading-5 ${color}`}>{children}</span>;
}

function Banner({ children }: { children: React.ReactNode }) {
  return (
    <div role="alert" className="mx-3 mt-2 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-300">
      <AlertIcon />
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5 break-words">{children}</div>
    </div>
  );
}

export function Editor({ scope, title, docs, limit }: { scope: Scope; title: string; docs: Documents; limit: number }) {
  const entry = docs.entries[keyOf(scope)];
  const dirty = isDirty(entry);
  const doc = entry?.doc ?? null;
  const copy = COPY[scope.kind];
  const draft = entry?.draft ?? "";
  const over = draft.length > limit;
  const saving = entry?.saving ?? false;
  const canSave = dirty && !over && !saving;

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (canSave) void docs.save(scope);
    }
  }

  const status = saving
    ? <Pill tone="muted"><SpinnerIcon />Saving…</Pill>
    : !doc
      ? <Pill tone="muted">{entry?.error ? "Unavailable" : "Loading…"}</Pill>
      : dirty
        ? <Pill tone="amber">Unsaved changes</Pill>
        : doc.sha256 === null
          ? <Pill tone="muted">Not created yet</Pill>
          : <Pill tone="green"><CheckIcon />Saved</Pill>;

  return (
    <section aria-label={title} className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 px-3 py-2">
        <h2 className="max-w-[40%] shrink-0 truncate text-sm font-semibold" title={`${title}. ${copy.about}`}>{title}</h2>
        {doc && (
          <p className="flex min-w-0 flex-1 items-center gap-1 text-[11px] text-muted-foreground">
            {scope.kind === "global"
              ? <span className="shrink-0 rounded bg-state-hover px-1 py-0.5 font-medium" title="Stored on the bb server, which adds it to threads on every machine">All machines</span>
              : doc.host && <span className="shrink-0 rounded bg-state-hover px-1 py-0.5 font-medium">{doc.host}</span>}
            <code className="min-w-0 truncate rounded bg-state-hover px-1 py-0.5 font-mono" title={doc.path}>{doc.path}</code>
          </p>
        )}
        <span className="ml-auto shrink-0">{status}</span>
      </header>

      {entry?.conflict && (
        <Banner>
          <p>This file was changed somewhere else after you opened it. Nothing was saved.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={outlineButton} onClick={() => docs.takeTheirs(scope)}>Load their version</button>
            <button type="button" className={outlineButton} onClick={() => void docs.save(scope, true)}>Overwrite with mine</button>
          </div>
        </Banner>
      )}
      {entry?.error && (
        <Banner>
          <p>{entry.error}</p>
          {!doc && <button type="button" className={outlineButton} onClick={() => void docs.load(scope)}>Try again</button>}
        </Banner>
      )}

      <div className="flex min-h-0 flex-1 flex-col px-3 py-2">
        <textarea
          aria-label={`${title} instructions`}
          value={draft}
          disabled={!doc}
          spellCheck={false}
          placeholder={doc ? `${copy.about}\n\n${copy.hint}` : ""}
          onChange={(event) => docs.edit(scope, event.target.value)}
          onKeyDown={onKeyDown}
          className="min-h-40 w-full flex-1 resize-none rounded-md border border-input bg-transparent p-2.5 font-mono text-xs leading-5 placeholder:text-muted-foreground/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
        />
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-1.5">
        <p role="status" className={`text-[11px] ${over ? "text-destructive" : "text-muted-foreground"}`}>
          <span className="tabular-nums">{draft.length.toLocaleString()} / {limit.toLocaleString()}</span>
          {over ? " · too long to save" : doc && entry?.savedAt && !dirty ? " · Saved. New sessions will use it." : doc && !draft.trim() ? " · An empty file is ignored." : ""}
        </p>
        <div className="flex gap-1.5">
          <button type="button" className={ghostButton} disabled={!dirty || saving} onClick={() => docs.revert(scope)}>Revert</button>
          <button type="button" className={primaryButton} disabled={!canSave} onClick={() => void docs.save(scope)}>
            Save
            <kbd className="hidden rounded border border-background/30 px-1 font-sans text-[10px] font-normal opacity-70 sm:inline">{SAVE_HINT}</kbd>
          </button>
        </div>
      </footer>
    </section>
  );
}
