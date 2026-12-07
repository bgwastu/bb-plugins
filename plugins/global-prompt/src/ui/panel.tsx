import { useCallback, useEffect, useMemo, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { GlobalPromptContract, ProjectRow, Scope } from "../../contract.js";
import { errorText, isDirty, keyOf, useDocuments } from "./documents.js";
import { Editor } from "./editor.js";
import { fieldClass, FolderIcon, GlobeIcon, outlineButton, SearchIcon } from "./kit.js";

const GLOBAL: Scope = { kind: "global" };

function Item({ active, dirty, icon, title, detail, hover, onClick }: {
  active: boolean; dirty: boolean; icon: React.ReactNode; title: string; detail: string; hover?: string; onClick(): void;
}) {
  return (
    <button
      type="button"
      title={hover}
      aria-current={active ? "true" : undefined}
      onClick={onClick}
      className={`flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${active ? "bg-state-active" : "hover:bg-state-hover"}`}
    >
      <span className="grid size-7 shrink-0 place-items-center rounded-md border border-input text-muted-foreground">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{title}</span>
        <span className="block truncate text-xs text-muted-foreground">{detail}</span>
      </span>
      {dirty && <span role="img" aria-label="Unsaved changes" className="size-1.5 shrink-0 rounded-full bg-amber-500" />}
    </button>
  );
}

export function InstructionsPanel() {
  const rpc = useRpc<GlobalPromptContract>();
  const docs = useDocuments();
  const [projects, setProjects] = useState<ProjectRow[] | null>(null);
  const [limit, setLimit] = useState(100_000);
  const [failure, setFailure] = useState("");
  const [selected, setSelected] = useState<Scope>(GLOBAL);
  const [filter, setFilter] = useState("");

  const loadProjects = useCallback(() => {
    setFailure("");
    rpc.call("overview", {}).then((result) => {
      setProjects(result.projects);
      setLimit(result.limit);
    }, (caught: unknown) => setFailure(errorText(caught)));
  }, [rpc]);
  useEffect(loadProjects, [loadProjects]);

  const { load } = docs;
  const selectedKey = keyOf(selected);
  useEffect(() => { void load(selected); }, [load, selected]);

  const anyDirty = Object.values(docs.entries).some(isDirty);
  useEffect(() => {
    if (!anyDirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [anyDirty]);

  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return (projects ?? []).filter((project) => !needle || `${project.name} ${project.host ?? ""} ${project.path}`.toLowerCase().includes(needle));
  }, [projects, filter]);
  const project = selected.kind === "project" ? projects?.find((row) => row.id === selected.projectId) : undefined;
  const title = selected.kind === "global" ? "Global instructions" : project?.name ?? "Project";
  const dirtyOf = (scope: Scope) => isDirty(docs.entries[keyOf(scope)]);

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      <aside className="hidden w-72 shrink-0 flex-col gap-3 border-r p-3 md:flex">
        <Item active={selected.kind === "global"} dirty={dirtyOf(GLOBAL)} icon={<GlobeIcon />} title="Global" detail="Every agent, every project" onClick={() => setSelected(GLOBAL)} />
        <div className="flex min-h-0 flex-1 flex-col gap-1.5">
          <div className="flex items-center justify-between px-2">
            <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Projects</h2>
            {projects && <span className="text-xs tabular-nums text-muted-foreground">{projects.length}</span>}
          </div>
          {projects && projects.length > 6 && (
            <label className="relative block">
              <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-muted-foreground"><SearchIcon /></span>
              <input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter projects" aria-label="Filter projects" className={`${fieldClass} pl-8`} />
            </label>
          )}
          <nav aria-label="Project instructions" className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain">
            {!projects && !failure && [0, 1, 2].map((row) => <div key={row} className="h-11 rounded-md bg-state-hover/60 motion-safe:animate-pulse" />)}
            {failure && (
              <div role="alert" className="space-y-2 px-2 text-xs text-destructive">
                <p className="break-words">{failure}</p>
                <button type="button" className={outlineButton} onClick={loadProjects}>Try again</button>
              </div>
            )}
            {projects && shown.length === 0 && (
              <p className="px-2 py-1 text-xs text-muted-foreground">{projects.length === 0 ? "No projects yet." : `No project matches “${filter.trim()}”.`}</p>
            )}
            {shown.map((row) => {
              const scope: Scope = { kind: "project", projectId: row.id };
              return (
                <Item key={row.id} active={selectedKey === keyOf(scope)} dirty={dirtyOf(scope)} icon={<FolderIcon />}
                  title={row.name} detail={row.host ?? row.path} hover={row.path} onClick={() => setSelected(scope)} />
              );
            })}
          </nav>
        </div>
      </aside>

      <div className="border-b p-3 md:hidden">
        <select
          aria-label="Instructions to edit"
          value={selectedKey}
          onChange={(event) => setSelected(event.target.value === "global" ? GLOBAL : { kind: "project", projectId: event.target.value.slice("project:".length) })}
          className={fieldClass}
        >
          <option value="global">{dirtyOf(GLOBAL) ? "• " : ""}Global instructions</option>
          {(projects ?? []).map((row) => (
            <option key={row.id} value={`project:${row.id}`}>{dirtyOf({ kind: "project", projectId: row.id }) ? "• " : ""}{row.name}</option>
          ))}
        </select>
      </div>

      <main className="min-h-0 min-w-0 flex-1">
        <Editor key={selectedKey} scope={selected} title={title} docs={docs} limit={limit} />
      </main>
    </div>
  );
}
