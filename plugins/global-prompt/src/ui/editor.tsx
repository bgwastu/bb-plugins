import type { KeyboardEvent } from "react";
import type { Scope } from "../../contract.js";
import { isDirty, keyOf, type Documents } from "./documents.js";
import { AlertIcon, CheckIcon, ghostButton, outlineButton, primaryButton, SpinnerIcon } from "./kit.js";

const SAVE_HINT = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘S" : "Ctrl S";

const COPY = {
  global: {
    about: "Added to the system prompt of every agent, in every project.",
    hint: "Instructions every agent should follow, for example:\n\n- Answer in the language the user writes in.\n- Prefer small changes that are easy to review.\n- Ask before deleting files.",
  },
  project: {
    about: "Added after the global instructions, for agents working in this project only.",
    hint: "What an agent should know about this project: how to build and test it, the conventions to follow, what to leave alone.",
  },
};

function Pill({ tone, children }: { tone: "muted" | "amber" | "green"; children: React.ReactNode }) {
  const color = {
    muted: "border-input text-muted-foreground",
    amber: "border-amber-500/40 text-amber-700 dark:text-amber-400",
    green: "border-emerald-500/40 text-emerald-700 dark:text-emerald-400",
  }[tone];
  return <span className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${color}`}>{children}</span>;
}

function Banner({ children }: { children: React.ReactNode }) {
  return (
    <div role="alert" className="mx-4 mt-3 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300 md:mx-6">
      <AlertIcon />
      <div className="min-w-0 flex-1 space-y-2 break-words">{children}</div>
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
      <header className="space-y-1.5 px-4 pt-4 md:px-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="min-w-0 truncate text-base font-semibold" title={title}>{title}</h2>
          {status}
        </div>
        <p className="text-xs text-muted-foreground">{copy.about}</p>
        {doc && (
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            {doc.host && <span className="shrink-0 rounded bg-state-hover px-1.5 py-0.5 font-medium">{doc.host}</span>}
            <code className="min-w-0 truncate rounded bg-state-hover px-1.5 py-0.5 font-mono" title={doc.path}>{doc.path}</code>
          </p>
        )}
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

      <div className="flex min-h-0 flex-1 flex-col px-4 py-3 md:px-6">
        <textarea
          aria-label={`${title} instructions`}
          value={draft}
          disabled={!doc}
          spellCheck={false}
          placeholder={doc ? copy.hint : ""}
          onChange={(event) => docs.edit(scope, event.target.value)}
          onKeyDown={onKeyDown}
          className="min-h-48 w-full flex-1 resize-none rounded-lg border border-input bg-transparent p-3 font-mono text-[13px] leading-relaxed placeholder:text-muted-foreground/70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
        />
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5 md:px-6">
        <p role="status" className={`text-xs ${over ? "text-destructive" : "text-muted-foreground"}`}>
          <span className="tabular-nums">{draft.length.toLocaleString()} / {limit.toLocaleString()}</span>
          {over ? " · too long to save" : doc && entry?.savedAt && !dirty ? " · Saved. New sessions will use it." : doc && !draft.trim() ? " · An empty file is ignored." : ""}
        </p>
        <div className="flex gap-2">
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
