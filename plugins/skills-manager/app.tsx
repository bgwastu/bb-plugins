import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { definePluginApp, experimental_Icon as Icon, useBbContext, useSdk,
  type PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";
import { type Plugin, type Skill, isBuiltInSkill, originOf, providerLabel, scopeLabels } from "./inventory.js";
import { SkillDetail, type Workspace } from "./skill-detail.js";
import { Registry } from "./registry.js";
import { buttonClass, errorClass, fieldClass, mutedClass, errorMessage } from "./styles.js";

type Project = Awaited<ReturnType<PluginBrowserBbSdk["projects"]["list"]>>[number];
type Environment = Awaited<ReturnType<PluginBrowserBbSdk["environments"]["list"]>>[number];

const tabs = [
  { id: "user", label: "User" },
  { id: "built-in", label: "Built-in" },
  { id: "registry", label: "Browse registry" },
] as const;

type SkillsTab = (typeof tabs)[number]["id"];

function SkillsPanel() {
  const sdk = useSdk();
  const context = useBbContext();
  const [projects, setProjects] = useState<Project[]>([]);
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [environments, setEnvironments] = useState<{ projectId: string; values: Environment[] }>({ projectId: "", values: [] });
  const [inventory, setInventory] = useState<{ key: string; skills: Skill[] } | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const [confirmation, setConfirmation] = useState<Skill[]>([]);
  const [removing, setRemoving] = useState(false);
  const [removedMessage, setRemovedMessage] = useState("");
  const [removalErrors, setRemovalErrors] = useState<string[]>([]);
  const [showFilters, setShowFilters] = useState(false);
  const selectAll = useRef<HTMLInputElement>(null);
  const removalDialog = useRef<HTMLDialogElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const dirty = useRef(false);
  const [search, setSearch] = useState("");
  const [source, setSource] = useState("");
  const [provider, setProvider] = useState("");
  const [editable, setEditable] = useState(false);
  const [view, setView] = useState<SkillsTab>("user");
  const [reload, setReload] = useState(0);
  const [setupReload, setSetupReload] = useState(0);
  const [setupError, setSetupError] = useState("");
  const [inventoryError, setInventoryError] = useState("");
  const [environmentError, setEnvironmentError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    setSetupError("");
    const thread = context.threadId ? sdk.threads.get({ threadId: context.threadId, signal }).catch(() => null) : null;
    void Promise.all([
      sdk.projects.list({ includePersonal: true, signal }),
      sdk.plugins.list({ signal }),
      thread,
    ]).then(([availableProjects, installedPlugins, activeThread]) => {
      if (signal.aborted) return;
      setProjects(availableProjects);
      setPlugins(installedPlugins.plugins);
      setWorkspace((current) => {
        if (current) return current;
        const project = availableProjects.find(({ id }) => id === (activeThread?.projectId ?? context.projectId))
          ?? availableProjects.find(({ kind }) => kind === "personal") ?? availableProjects[0];
        if (!project) return null;
        const environmentId = activeThread?.projectId === project.id ? activeThread.environmentId : null;
        return { projectId: project.id, environmentId };
      });
    }).catch((caught: unknown) => {
      if (!signal.aborted) setSetupError(errorMessage(caught));
    });
    return () => controller.abort();
  }, [sdk, context.projectId, context.threadId, setupReload]);

  const projectId = workspace?.projectId ?? "";
  const environmentId = workspace?.environmentId ?? null;
  const workspaceKey = JSON.stringify([projectId, environmentId]);
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    setEnvironmentError("");
    void (async () => {
      const values: Environment[] = [];
      const limit = 100;
      for (let offset = 0; !controller.signal.aborted; offset += limit) {
        const page = await sdk.environments.list({
          projectId, limit, offset, status: "ready", signal: controller.signal,
        });
        values.push(...page);
        if (page.length < limit) break;
      }
      if (!controller.signal.aborted) setEnvironments({ projectId, values });
    })().catch((caught: unknown) => {
      if (!controller.signal.aborted) setEnvironmentError(errorMessage(caught));
    });
    return () => controller.abort();
  }, [sdk, projectId, setupReload]);

  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    setLoading(true);
    setInventoryError("");
    void sdk.skills.list({ projectId, environmentId, signal: controller.signal })
      .then(({ skills }) => {
        if (!controller.signal.aborted) setInventory({ key: workspaceKey, skills });
      })
      .catch((caught: unknown) => {
        if (!controller.signal.aborted) setInventoryError(errorMessage(caught));
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [sdk, projectId, environmentId, workspaceKey, reload, setupReload]);

  const skills = inventory?.key === workspaceKey ? inventory.skills : [];
  const owners = useMemo(() => new Map(plugins.map((plugin) => [plugin.id, plugin])), [plugins]);
  const showInventory = view !== "registry";
  const userView = view === "user";
  const tabSkills = showInventory ? skills.filter((skill) => isBuiltInSkill(skill) === (view === "built-in")) : [];
  const scopes = [...new Set(tabSkills.map((skill) => skill.scope))];
  const providers = [...new Set(tabSkills.flatMap((skill) => skill.providers))].sort();
  const searchTerm = search.trim().toLowerCase();
  const selected = tabSkills.find((skill) => skill.id === selectedId);
  const installedIds = new Set(skills.flatMap((skill) => skill.registrySkillId ? [skill.registrySkillId] : []));
  const visible = tabSkills.filter((skill) => {
    if (source && skill.scope !== source) return false;
    if (provider && !skill.providers.includes(provider)) return false;
    if (editable && !skill.manageable) return false;
    return !searchTerm || [skill.name, skill.description, skill.filePath, originOf(skill, owners)]
      .some((text) => text?.toLowerCase().includes(searchTerm));
  }).sort((a, b) => a.name.localeCompare(b.name));
  const editableVisible = userView ? visible.filter((skill) => skill.manageable) : [];
  const marked = userView ? tabSkills.filter((skill) => skill.manageable && checked.has(skill.id)) : [];
  const markedVisible = editableVisible.filter((skill) => checked.has(skill.id)).length;
  const filtersSet = Boolean(source || provider || editable);

  useEffect(() => {
    if (selectedId) detail.current?.focus();
  }, [selectedId, showInventory]);

  useEffect(() => {
    if (selectAll.current) {
      selectAll.current.indeterminate = markedVisible > 0 && markedVisible < editableVisible.length;
    }
  }, [markedVisible, editableVisible.length, showInventory]);

  useEffect(() => {
    if (confirmation.length && !removalDialog.current?.open) removalDialog.current?.showModal();
    if (!confirmation.length && removalDialog.current?.open) removalDialog.current?.close();
  }, [confirmation.length]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty.current) event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  /** True when it is fine to leave the open skill: nothing unsaved, or the user agrees to drop it. */
  function discardOk(): boolean {
    return !dirty.current || window.confirm("Discard your unsaved changes to SKILL.md?");
  }

  function changeTab(next: SkillsTab): void {
    if (view === next || !discardOk()) return;
    setView(next);
    setSelectedId("");
    setChecked(new Set());
    setSource("");
    setProvider("");
    setEditable(false);
    setRemovedMessage("");
    setRemovalErrors([]);
  }

  function navigateTabs(event: KeyboardEvent<HTMLDivElement>): void {
    const current = tabs.findIndex((tab) => tab.id === view);
    const last = tabs.length - 1;
    let index: number;
    switch (event.key) {
      case "ArrowLeft": index = current === 0 ? last : current - 1; break;
      case "ArrowRight": index = current === last ? 0 : current + 1; break;
      case "Home": index = 0; break;
      case "End": index = last; break;
      default: return;
    }
    event.preventDefault();
    changeTab(tabs[index].id);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus();
  }

  function changeWorkspace(next: Workspace): void {
    if (!discardOk()) return;
    setWorkspace(next);
    setSelectedId("");
    setChecked(new Set());
    setRemovalErrors([]);
    setRemovedMessage("");
    setSource("");
    setProvider("");
    setInventoryError("");
  }

  function reloadInventory(): void {
    setReload((n) => n + 1);
  }

  function checkSkills(ids: Iterable<string>, enabled: boolean): void {
    setChecked((previous) => {
      const next = new Set(previous);
      for (const id of ids) {
        if (enabled) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  async function removeSelected(): Promise<void> {
    if (!workspace || removing || confirmation.length === 0) return;
    setRemoving(true);
    setRemovedMessage("");
    setRemovalErrors([]);
    const removed = new Set<string>();
    const failures: string[] = [];
    for (const skill of confirmation) {
      try {
        await sdk.skills.remove({ ...workspace, skillId: skill.id });
        removed.add(skill.id);
      } catch (caught) {
        failures.push(`${skill.name} · ${errorMessage(caught)}`);
      }
    }

    setInventory((current) => current?.key === workspaceKey
      ? { key: current.key, skills: current.skills.filter((skill) => !removed.has(skill.id)) }
      : current);
    checkSkills(removed, false);
    setSelectedId((current) => removed.has(current) ? "" : current);
    setRemovalErrors(failures);
    setRemovedMessage(removed.size ? `Deleted ${removed.size} ${removed.size === 1 ? "skill" : "skills"}.` : "");
    setConfirmation([]);
    setRemoving(false);
    reloadInventory();
  }

  function selectVisible(event: ChangeEvent<HTMLInputElement>): void {
    checkSkills(editableVisible.map((skill) => skill.id), event.target.checked);
  }

  return (
    <div className="h-full overflow-y-auto bg-background">
      <main className="@container space-y-3 p-3">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <div role="tablist" aria-label="Skills" onKeyDown={navigateTabs}
            className="flex items-center gap-0.5 rounded-md border p-0.5">
            {tabs.map(({ id, label }) => (
              <button key={id} id={`skills-tab-${id}`} role="tab" type="button"
                aria-selected={view === id} aria-controls="skills-tab-content" tabIndex={view === id ? 0 : -1}
                className="rounded px-2 py-1 text-xs font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-selected:bg-muted"
                onClick={() => changeTab(id)}>{label}</button>
            ))}
          </div>
        </header>

        {setupError && <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className={errorClass}>{setupError}</p>
          <button className={buttonClass} onClick={() => setSetupReload((n) => n + 1)}>Retry</button>
        </div>}

        <div id="skills-tab-content" role="tabpanel" aria-labelledby={`skills-tab-${view}`} className="space-y-2">
        {!showInventory ? <Registry installed={installedIds} onInstalled={reloadInventory} /> : (
          <>
            <section aria-label="Skill location" className="grid grid-cols-2 items-end gap-2 @min-[500px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
              <label className="space-y-0.5 text-xs font-medium">Project
                <select className={fieldClass} value={projectId} disabled={projects.length === 0}
                  onChange={(event) => changeWorkspace({ projectId: event.target.value, environmentId: null })}
                >
                  {projects.length === 0 && <option value="">Loading projects…</option>}
                  {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
              </label>
              <label className="space-y-0.5 text-xs font-medium">Workspace
                <select className={fieldClass} value={environmentId ?? ""} disabled={!projectId}
                  onChange={(event) => changeWorkspace({ projectId, environmentId: event.target.value || null })}
                >
                  <option value="">Project default</option>
                  {environmentId && !environments.values.some((env) => env.id === environmentId) && (
                    <option value={environmentId}>Current thread workspace</option>
                  )}
                  {environments.projectId === projectId && environments.values.map((env) => (
                    <option key={env.id} value={env.id}>{env.name ?? env.branchName ?? env.path ?? env.id}</option>
                  ))}
                </select>
              </label>
              <button className={`${buttonClass} col-span-2 justify-self-start @min-[500px]:col-span-1`}
                disabled={!workspace || loading || removing} onClick={() => setSetupReload((n) => n + 1)}>
                <Icon name="RefreshCw" className="size-3.5" aria-hidden />
                {loading ? "Refreshing…" : "Refresh"}
              </button>
              {environmentError && <p role="alert" className={`${errorClass} col-span-full`}>{environmentError}</p>}
            </section>
            <div className="flex items-center gap-1.5">
              <input aria-label="Search skills" className={`${fieldClass} flex-1`} type="search"
                placeholder="Search skills or owners" value={search} onChange={(event) => setSearch(event.target.value)} />
              <button className={`${buttonClass} aria-expanded:bg-muted`} aria-expanded={showFilters}
                onClick={() => setShowFilters((open) => !open)}
              >
                <Icon name="Filter" className="size-3.5" aria-hidden />
                Filters{filtersSet ? " •" : ""}
              </button>
            </div>
            {showFilters && (
              <section aria-label="Inventory filters" className="grid grid-cols-2 gap-2 rounded-md border p-2">
                <label className="space-y-0.5 text-xs font-medium">Source
                  <select className={fieldClass} value={source} onChange={(event) => setSource(event.target.value)}>
                    <option value="">All sources</option>
                    {scopes.map((scope) => <option key={scope} value={scope}>{scopeLabels[scope]}</option>)}
                  </select>
                </label>
                <label className="space-y-0.5 text-xs font-medium">Provider
                  <select className={fieldClass} value={provider} onChange={(event) => setProvider(event.target.value)}>
                    <option value="">All providers</option>
                    {providers.map((id) => <option key={id} value={id}>{providerLabel(id)}</option>)}
                  </select>
                </label>
                {userView && <label className="col-span-2 flex items-center gap-1.5 text-xs font-medium">
                  <input type="checkbox" className="accent-current" checked={editable}
                    onChange={(event) => setEditable(event.target.checked)} />
                  Editable only
                </label>}
              </section>
            )}

            {inventoryError && <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className={errorClass}>{inventoryError}</p>
              <button className={buttonClass} onClick={reloadInventory}>Retry</button>
            </div>}
            {removedMessage && <p role="status" className={mutedClass}>{removedMessage}</p>}
            {removalErrors.length > 0 && (
              <div role="alert" className="rounded-md border border-destructive/30 px-2 py-1.5 text-xs text-destructive">
                <p className="font-medium">{removalErrors.length} {removalErrors.length === 1 ? "skill" : "skills"} could not be deleted.</p>
                <ul>{removalErrors.map((failure, index) => <li key={index}>{failure}</li>)}</ul>
              </div>
            )}
            {!inventoryError && workspace && inventory?.key !== workspaceKey && (
              <p role="status" className={mutedClass}>Loading skills…</p>
            )}

            <div className={selected ? "grid items-start gap-2 @min-[800px]:grid-cols-[minmax(0,1fr)_minmax(21rem,0.8fr)]" : "grid gap-2"}>
              {selected && workspace && (
                <div ref={detail} tabIndex={-1} className="min-w-0 @min-[800px]:sticky @min-[800px]:top-0 @min-[800px]:order-2">
                  <SkillDetail key={`${workspaceKey}:${selected.id}`}
                    skill={selected} dirtyRef={dirty} owner={selected.pluginId && selected.providers.length === 0 ? owners.get(selected.pluginId) : undefined}
                    origin={originOf(selected, owners)} workspace={workspace} onChange={reloadInventory}
                    onClose={() => { if (discardOk()) setSelectedId((current) => current === selected.id ? "" : current); }} />
                </div>
              )}
              <section aria-label={userView ? "User skills" : "Built-in and plugin skills"} className="min-w-0 overflow-hidden rounded-md border">
                <div className="flex min-h-8 flex-wrap items-center gap-1.5 border-b bg-muted/35 px-2 py-1">
                  <div className="inline-flex flex-1 items-center gap-2 text-xs font-medium">
                    {userView && <input ref={selectAll} type="checkbox" className="size-3.5 accent-current"
                      aria-label="Select all visible editable skills"
                      disabled={editableVisible.length === 0 || removing}
                      checked={editableVisible.length > 0 && markedVisible === editableVisible.length}
                      onChange={selectVisible} />}
                    <span aria-live="polite">
                      {marked.length ? `${marked.length} selected` : `${visible.length} of ${tabSkills.length} skills`}
                    </span>
                  </div>
                  {marked.length > 0 && (
                    <>
                      <button className="rounded px-2 py-1 text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => setChecked(new Set())}>Clear</button>
                      <button className={`${buttonClass} min-h-6 border-destructive/25 py-0.5 text-destructive`}
                        disabled={removing || loading} onClick={() => setConfirmation(marked)}>Delete selected</button>
                    </>
                  )}
                </div>
                {inventory?.key === workspaceKey && visible.length === 0 && (
                  <div className="space-y-2 p-3">
                    <p className={mutedClass}>
                      {tabSkills.length ? "No skills match these filters." : userView ? "No user skills in this workspace." : "No built-in or plugin skills in this workspace."}
                    </p>
                    {tabSkills.length > 0 && (
                      <button className={buttonClass} onClick={() => {
                        setSearch("");
                        setSource("");
                        setProvider("");
                        setEditable(false);
                      }}>Clear filters</button>
                    )}
                  </div>
                )}
                <ul className="divide-y">
                  {visible.map((skill) => {
                    const origin = originOf(skill, owners);
                    const canSelect = userView && skill.manageable;
                    const isChecked = canSelect && checked.has(skill.id);
                    return (
                      <li key={skill.id} className={`flex min-h-9 items-center gap-1 px-2 ${isChecked ? "bg-muted/60" : ""}`}>
                        {canSelect ? (
                          <input type="checkbox" className="size-3.5 shrink-0 accent-current"
                            aria-label={`Select ${skill.name}`} checked={isChecked} disabled={removing}
                            onChange={(event) => checkSkills([skill.id], event.target.checked)} />
                        ) : (
                          <span className="inline-flex size-3.5 shrink-0 items-center justify-center text-muted-foreground"
                            role="img" aria-label="Managed by its source" title="Managed by its source">
                            <Icon name="Lock" fallback="Circle" className="size-3" aria-hidden />
                          </span>
                        )}
                        <button className="grid min-h-8 min-w-0 flex-1 items-center gap-x-2 rounded px-1.5 py-1 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-muted sm:grid-cols-[minmax(0,1fr)_minmax(0,11rem)_auto]"
                          onClick={() => { if (skill.id === selectedId || discardOk()) setSelectedId(skill.id); }} aria-pressed={selected?.id === skill.id}>
                          <span className="block truncate text-sm font-medium" title={skill.description ?? skill.name}>{skill.name}</span>
                          <span className="block truncate text-xs text-muted-foreground" title={origin}>{origin}</span>
                          <Icon name="ChevronRight" className="hidden size-3 text-muted-foreground sm:inline" aria-hidden />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            </div>
          </>
        )}

        </div>

        <dialog ref={removalDialog} aria-labelledby="confirm-delete-skills"
          className="m-auto w-[calc(100%_-_2rem)] max-w-md rounded-lg border bg-background p-3 text-foreground shadow-lg backdrop:bg-black/50"
          onCancel={(event) => { event.preventDefault(); if (!removing) setConfirmation([]); }}>
          <h2 id="confirm-delete-skills" className="text-sm font-semibold">
            Delete {confirmation.length} {confirmation.length === 1 ? "skill" : "skills"}?
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">BB will remove the selected skill folders from their sources.</p>
          <ul className="my-2 max-h-36 divide-y overflow-y-auto rounded border text-xs">
            {confirmation.map((skill) => (
              <li key={skill.id} className="px-2 py-1">
                <p className="font-medium">{skill.name}</p>
                <p className="break-all text-muted-foreground">{skill.filePath}</p>
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-1.5">
            <button className={buttonClass} autoFocus disabled={removing} onClick={() => setConfirmation([])}>Cancel</button>
            <button className={`${buttonClass} bg-destructive text-white hover:bg-destructive/85`} disabled={removing}
              onClick={() => void removeSelected()}>{removing ? "Deleting…" : "Delete skills"}</button>
          </div>
        </dialog>
      </main>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "skills-manager",
    title: "Skills Manager",
    icon: "Toolbox",
    path: "skills-manager",
    component: SkillsPanel,
  });
});
