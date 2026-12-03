import { useEffect, useMemo, useRef, useState } from "react";
import { definePluginApp, useBbContext, useSdk,
  type PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";
import { type Plugin, type Skill, originOf, providerLabel, scopeLabels } from "./inventory.js";
import { SkillDetail, type Workspace } from "./skill-detail.js";
import { Registry } from "./registry.js";
import { buttonClass, errorClass, fieldClass, mutedClass, errorMessage } from "./styles.js";

type Project = Awaited<ReturnType<PluginBrowserBbSdk["projects"]["list"]>>[number];
type Environment = Awaited<ReturnType<PluginBrowserBbSdk["environments"]["list"]>>[number];

function SkillsPanel() {
  const sdk = useSdk();
  const context = useBbContext();
  const [projects, setProjects] = useState<Project[]>([]);
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [environments, setEnvironments] = useState<{ projectId: string; values: Environment[] }>({ projectId: "", values: [] });
  const [inventory, setInventory] = useState<{ key: string; skills: Skill[] } | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const detail = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [source, setSource] = useState("");
  const [provider, setProvider] = useState("");
  const [editable, setEditable] = useState(false);
  const [view, setView] = useState<"inventory" | "registry">("inventory");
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
  const scopes = [...new Set(skills.map((skill) => skill.scope))];
  const providers = [...new Set(skills.flatMap((skill) => skill.providers))].sort();
  const groups = new Map<string, Skill[]>();
  const searchTerm = search.trim().toLowerCase();
  const selected = skills.find((skill) => skill.id === selectedId);
  const installedIds = new Set(skills.flatMap((skill) => skill.registrySkillId ? [skill.registrySkillId] : []));

  useEffect(() => {
    if (selectedId) detail.current?.focus();
  }, [selectedId]);

  for (const skill of skills) {
    if (source && skill.scope !== source) continue;
    if (provider && !skill.providers.includes(provider)) continue;
    if (editable && !skill.manageable) continue;
    const origin = originOf(skill, owners);
    if (searchTerm && ![skill.name, skill.description, skill.filePath, origin].some((text) => text?.toLowerCase().includes(searchTerm))) continue;
    const group = groups.get(origin) ?? [];
    group.push(skill);
    groups.set(origin, group);
  }

  function changeWorkspace(next: Workspace): void {
    setWorkspace(next);
    setSelectedId("");
    setSource("");
    setProvider("");
    setInventoryError("");
  }

  function reloadInventory(): void {
    setReload((n) => n + 1);
  }

  return (
    <div className="h-full overflow-y-auto bg-background">
      <main className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-semibold">{view === "inventory" ? "Skill inventory" : "Skills registry"}</h1>
          <div role="group" aria-label="Skills view" className="flex gap-1">
            <button className={`${buttonClass} aria-pressed:bg-muted`} aria-pressed={view === "inventory"}
              onClick={() => setView("inventory")}>Inventory</button>
            <button className={`${buttonClass} aria-pressed:bg-muted`} aria-pressed={view === "registry"}
              onClick={() => setView("registry")}>Browse registry</button>
          </div>
        </header>

        {setupError && <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className={errorClass}>{setupError}</p>
          <button className={buttonClass} onClick={() => setSetupReload((n) => n + 1)}>Retry</button>
        </div>}

        {view === "registry" ? <Registry installed={installedIds} onInstalled={reloadInventory} /> : (
          <>
            <section aria-label="Inventory filters" className="space-y-3 rounded-lg border p-3">
              <div className="grid grid-cols-2 items-end gap-2 md:grid-cols-[1fr_1.2fr_auto]">
                <label className="space-y-1 text-xs font-medium">Project
                  <select className={fieldClass} value={projectId}
                    disabled={projects.length === 0}
                    onChange={(event) => changeWorkspace({ projectId: event.target.value, environmentId: null })}
                  >
                    {projects.length === 0 && <option value="">Loading projects…</option>}
                    {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                  </select>
                </label>
                <label className="space-y-1 text-xs font-medium">Workspace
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
                <button className={buttonClass} disabled={loading || !workspace}
                  onClick={() => setSetupReload((n) => n + 1)}
                >{loading ? "Refreshing…" : "Refresh inventory"}</button>
              </div>
              {environmentError && <p role="alert" className={errorClass}>{environmentError}</p>}

              <div className="grid grid-cols-2 items-end gap-2 md:grid-cols-[2fr_1fr_1fr_auto]">
                <label className="col-span-2 space-y-1 text-xs font-medium md:col-span-1">Search
                  <input className={fieldClass} placeholder="Skill name or owner" value={search}
                    onChange={(event) => setSearch(event.target.value)} />
                </label>
                <label className="space-y-1 text-xs font-medium">Source
                  <select className={fieldClass} value={source} onChange={(event) => setSource(event.target.value)}>
                    <option value="">All sources</option>
                    {scopes.map((scope) => <option key={scope} value={scope}>{scopeLabels[scope]}</option>)}
                  </select>
                </label>
                <label className="space-y-1 text-xs font-medium">Provider
                  <select className={fieldClass} value={provider} onChange={(event) => setProvider(event.target.value)}>
                    <option value="">All providers</option>
                    {providers.map((id) => <option key={id} value={id}>{providerLabel(id)}</option>)}
                  </select>
                </label>
                <label className="flex min-h-8 items-center gap-2 text-xs font-medium">
                  <input type="checkbox" className="accent-current" checked={editable}
                    onChange={(event) => setEditable(event.target.checked)} />
                  Editable only
                </label>
              </div>
            </section>

            {inventoryError && <p role="alert" className={errorClass}>{inventoryError}</p>}
            {!inventoryError && workspace && inventory?.key !== workspaceKey &&
              <p role="status" className={mutedClass}>Loading skills…</p>}
            {inventory?.key === workspaceKey && !inventoryError && (
              <p className={mutedClass} role="status">
                {Array.from(groups.values()).reduce((total, group) => total + group.length, 0)}
                {" of "}{skills.length} discovered skills
              </p>
            )}

            <div className={selected ? "grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]" : "grid gap-4"}>
              {selected && workspace && <div ref={detail} tabIndex={-1} className="min-w-0 lg:order-2">
                <SkillDetail key={`${workspaceKey}:${selected.id}`}
                  skill={selected} owner={selected.pluginId && selected.providers.length === 0 ? owners.get(selected.pluginId) : undefined}
                  origin={originOf(selected, owners)} workspace={workspace} onChange={reloadInventory}
                  onClose={() => setSelectedId((current) => current === selected.id ? "" : current)} />
              </div>}
              <div className="min-w-0 space-y-4">
                {inventory?.key === workspaceKey && groups.size === 0 && (
                  <p className={mutedClass}>{skills.length ? "No skills match these filters." : "BB discovered no skills in this workspace."}</p>
                )}
                {Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([origin, group]) => (
                  <section key={origin} className="rounded-lg border">
                    <h2 className="flex items-center justify-between gap-2 border-b bg-muted/35 px-3 py-2 text-xs font-semibold">
                      <span className="break-words">{origin}</span>
                      <span className={mutedClass}>{group.length}</span>
                    </h2>
                    <ul className="divide-y">
                      {group.map((skill) => (
                        <li key={skill.id}>
                          <button className="flex w-full min-w-0 items-center gap-2 rounded-sm px-3 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-muted"
                            onClick={() => setSelectedId(skill.id)} aria-pressed={selected?.id === skill.id}
                          >
                            <span className="min-w-0 flex-1">
                              <span className="block break-words text-sm font-medium">{skill.name}</span>
                              {skill.description && <span className="line-clamp-2 text-xs text-muted-foreground">{skill.description}</span>}
                            </span>
                            {skill.manageable && <span className={mutedClass}>Editable</span>}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            </div>
          </>
        )}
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
