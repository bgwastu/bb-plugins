import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from "react";
import {
  definePluginApp,
  experimental_copyToClipboard,
  experimental_useActiveComposer,
  useBbNavigate,
  useSdk,
  type PluginNewThreadPanelProps,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";

const HOST_PATH_DRAG_TYPE = "application/x-bb-host-path";
const EMPTY_HOSTS: readonly Host[] = [];

type Sdk = ReturnType<typeof useSdk>;
type Host = Awaited<ReturnType<Sdk["hosts"]["list"]>>[number];
type DirectoryListing = Awaited<ReturnType<Sdk["hosts"]["directory"]>>;
type DiscoveredRepos = Awaited<ReturnType<Sdk["hosts"]["experimental_discoverRepos"]>>;

interface HostPathDragPayload {
  version: 1;
  hostId: string;
  path: string;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function basename(path: string): string {
  const segments = path.split(/[\\/]+/u).filter(Boolean);
  return segments.at(-1) ?? path;
}

function parseFileUrlPath(value: string): string | null {
  const uri = value
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("#"));
  if (!uri) return null;

  try {
    const url = new URL(uri);
    if (url.protocol !== "file:") return null;
    let path = decodeURIComponent(url.pathname);
    if (url.hostname && url.hostname !== "localhost") {
      path = `//${url.hostname}${path}`;
    }
    if (/^\/[A-Za-z]:\//u.test(path)) path = path.slice(1);
    return path || null;
  } catch {
    return null;
  }
}

function parseHostPathPayload(value: string): HostPathDragPayload | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("version" in parsed) ||
      parsed.version !== 1 ||
      !("hostId" in parsed) ||
      typeof parsed.hostId !== "string" ||
      !("path" in parsed) ||
      typeof parsed.path !== "string"
    ) {
      return null;
    }
    return { version: 1, hostId: parsed.hostId, path: parsed.path };
  } catch {
    return null;
  }
}

function ProjectPicker({
  onProjectCreated,
}: {
  onProjectCreated(projectId: string): void | Promise<void>;
}) {
  const sdk = useSdk();
  const directoryRequestId = useRef(0);
  const repoRequestId = useRef(0);
  const [hosts, setHosts] = useState<readonly Host[]>(EMPTY_HOSTS);
  const [hostsLoading, setHostsLoading] = useState(true);
  const [hostsError, setHostsError] = useState<string | null>(null);
  const [hostId, setHostId] = useState("");
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [directoryError, setDirectoryError] = useState<string | null>(null);
  const [searchMode, setSearchMode] = useState<"folders" | "repos">("folders");
  const [searchQuery, setSearchQuery] = useState("");
  const [editingPath, setEditingPath] = useState(false);
  const [pathDraft, setPathDraft] = useState("");
  const [projectName, setProjectName] = useState("");
  const projectNameTouched = useRef(false);
  const [repoResult, setRepoResult] = useState<DiscoveredRepos | null>(null);
  const [reposLoading, setReposLoading] = useState(false);
  const [reposError, setReposError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const selectedHost = hosts.find((host) => host.id === hostId);
  const connectedHosts = useMemo(() => hosts.filter((host) => host.type === "persistent"), [hosts]);
  const currentPath = listing?.directory ?? "";
  const repos = repoResult?.repos ?? [];
  const normalizedSearch = searchQuery.trim().toLocaleLowerCase();
  const visibleFolders = useMemo(() => {
    const entries = listing?.entries.filter((entry) => entry.kind === "directory") ?? [];
    return normalizedSearch
      ? entries.filter(
          (entry) =>
            entry.name.toLocaleLowerCase().includes(normalizedSearch) ||
            entry.path.toLocaleLowerCase().includes(normalizedSearch),
        )
      : entries;
  }, [listing?.entries, normalizedSearch]);
  const visibleRepos = useMemo(() => {
    return normalizedSearch
      ? repos.filter(
          (repo) =>
            repo.name.toLocaleLowerCase().includes(normalizedSearch) ||
            repo.path.toLocaleLowerCase().includes(normalizedSearch),
        )
      : repos;
  }, [normalizedSearch, repos]);

  const loadDirectory = useCallback(
    async (nextHostId: string, path?: string) => {
      const requestId = ++directoryRequestId.current;
      setDirectoryLoading(true);
      setDirectoryError(null);
      setStatusMessage(null);
      try {
        const result = await sdk.hosts.directory({
          hostId: nextHostId,
          ...(path ? { path } : {}),
        });
        if (requestId !== directoryRequestId.current) return;
        setListing(result);
        setPathDraft(result.directory);
        setEditingPath(false);
        if (!projectNameTouched.current) setProjectName(basename(result.directory));
        setSearchMode("folders");
        setSearchQuery("");
      } catch (error) {
        if (requestId !== directoryRequestId.current) return;
        setListing(null);
        setDirectoryError(errorMessage(error, "Could not read this folder."));
      } finally {
        if (requestId === directoryRequestId.current) {
          setDirectoryLoading(false);
        }
      }
    },
    [sdk],
  );

  useEffect(() => {
    let active = true;
    setHostsLoading(true);
    sdk.hosts
      .list()
      .then((result) => {
        if (!active) return;
        const persistent = result.filter((host) => host.type === "persistent");
        setHosts(persistent);
        setHostId((current) => {
          if (current && persistent.some((host) => host.id === current)) {
            return current;
          }
          return (
            persistent.find((host) => host.status === "connected")?.id ?? persistent[0]?.id ?? ""
          );
        });
        setHostsError(null);
      })
      .catch((error: unknown) => {
        if (active) setHostsError(errorMessage(error, "Could not load machines."));
      })
      .finally(() => {
        if (active) setHostsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [sdk]);

  useEffect(() => {
    if (!hostId) {
      setListing(null);
      return;
    }
    void loadDirectory(hostId);
    return () => {
      directoryRequestId.current += 1;
    };
  }, [hostId, loadDirectory]);

  useEffect(() => {
    if (searchMode !== "repos" || !hostId) return;
    const requestId = ++repoRequestId.current;
    setReposLoading(true);
    setReposError(null);
    setRepoResult(null);
    sdk.hosts
      .experimental_discoverRepos({ hostId })
      .then((result) => {
        if (requestId === repoRequestId.current) setRepoResult(result);
      })
      .catch((error: unknown) => {
        if (requestId === repoRequestId.current) {
          setReposError(errorMessage(error, "Could not search repositories."));
        }
      })
      .finally(() => {
        if (requestId === repoRequestId.current) setReposLoading(false);
      });
    return () => {
      repoRequestId.current += 1;
    };
  }, [hostId, searchMode, sdk]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedHost || selectedHost.status !== "connected" || !currentPath) {
      setDirectoryError("Choose a folder on a connected machine.");
      return;
    }
    const name = projectName.trim();
    if (!name) {
      setDirectoryError("Enter a project name.");
      return;
    }

    setCreating(true);
    setDirectoryError(null);
    try {
      const project = await sdk.projects.create({
        name,
        source: { type: "local_path", hostId: selectedHost.id, path: currentPath },
      });
      try {
        await onProjectCreated(project.id);
        setStatusMessage("Project added and selected.");
      } catch {
        setStatusMessage("Project added. Select it from the project menu.");
      }
    } catch (error) {
      setDirectoryError(errorMessage(error, "Could not add this project."));
    } finally {
      setCreating(false);
    }
  };

  const startPathDrag = (event: DragEvent<HTMLElement>, path: string) => {
    event.dataTransfer.setData(
      HOST_PATH_DRAG_TYPE,
      JSON.stringify({ version: 1, hostId, path } satisfies HostPathDragPayload),
    );
    event.dataTransfer.effectAllowed = "copy";
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    const types = Array.from(event.dataTransfer.types);
    if (
      !types.includes(HOST_PATH_DRAG_TYPE) &&
      !types.includes("text/uri-list") &&
      !types.includes("Files")
    ) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDropActive(true);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDropActive(false);
    const payloadText = event.dataTransfer.getData(HOST_PATH_DRAG_TYPE);
    if (payloadText) {
      const payload = parseHostPathPayload(payloadText);
      if (!payload) {
        setDirectoryError("That BB folder drop has an invalid path.");
        return;
      }
      if (payload.hostId !== hostId) {
        setDirectoryError("That folder is on a different machine.");
        return;
      }
      void loadDirectory(hostId, payload.path);
      return;
    }

    const path = parseFileUrlPath(event.dataTransfer.getData("text/uri-list"));
    if (!path) {
      setDirectoryError(
        "This drop did not include a readable folder path. Browse folders or edit the path directly.",
      );
      return;
    }
    if (!hostId) return;
    void loadDirectory(hostId, path);
  };

  const copyCurrentPath = async () => {
    if (!currentPath) return;
    const copied = await experimental_copyToClipboard({ text: currentPath });
    setStatusMessage(copied ? "Path copied." : "Could not copy the path.");
  };

  const body = (() => {
    if (searchMode === "repos") {
      if (reposLoading)
        return <p className="p-3 text-sm text-muted-foreground">Searching recent repositories…</p>;
      if (reposError)
        return (
          <p role="alert" className="p-3 text-sm text-destructive">
            {reposError}
          </p>
        );
      if (visibleRepos.length === 0) {
        return (
          <p className="p-3 text-sm text-muted-foreground">
            {repos.length === 0
              ? "No recent repositories found."
              : "No repositories match this search."}
          </p>
        );
      }
      return (
        <div className="divide-y divide-border">
          {visibleRepos.map((repo) => (
            <button
              key={repo.path}
              type="button"
              draggable
              className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-muted"
              onClick={() => {
                if (repo.projectId) {
                  void onProjectCreated(repo.projectId);
                } else {
                  void loadDirectory(hostId, repo.path);
                }
              }}
              title={
                repo.projectId ? "Open this existing project" : "Browse this repository folder"
              }
              onDragStart={(event) => startPathDrag(event, repo.path)}
            >
              <span className="mt-0.5 text-muted-foreground" aria-hidden>
                ↳
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{repo.name}</span>
                <span className="block truncate font-mono text-xs text-muted-foreground">
                  {repo.path}
                </span>
              </span>
              {repo.projectId ? (
                <span className="shrink-0 text-xs text-muted-foreground">Added</span>
              ) : null}
            </button>
          ))}
          {repoResult?.truncated ? (
            <p className="px-3 py-2 text-xs text-muted-foreground">
              Showing a partial recent-repository list.
            </p>
          ) : null}
        </div>
      );
    }

    if (directoryLoading)
      return <p className="p-3 text-sm text-muted-foreground">Loading folders…</p>;
    if (directoryError)
      return (
        <p role="alert" className="p-3 text-sm text-destructive">
          {directoryError}
        </p>
      );
    if (visibleFolders.length === 0) {
      return (
        <p className="p-3 text-sm text-muted-foreground">
          {normalizedSearch ? "No folders match this search." : "No folders in this location."}
        </p>
      );
    }
    return (
      <div className="divide-y divide-border">
        {visibleFolders.map((entry) => (
          <button
            key={entry.path}
            type="button"
            draggable
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
            onClick={() => void loadDirectory(hostId, entry.path)}
            onDragStart={(event) => startPathDrag(event, entry.path)}
          >
            <span className="text-muted-foreground" aria-hidden>
              📁
            </span>
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
          </button>
        ))}
      </div>
    );
  })();

  return (
    <main className="flex h-full min-h-0 flex-col">
      <div className="mx-auto flex w-full max-w-3xl min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 sm:p-5">
        <header className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-base font-semibold text-foreground">Add project</h1>
            <p className="text-xs text-muted-foreground">
              Search repositories or browse a machine’s folders.
            </p>
          </div>
        </header>

        {hostsError ? (
          <p role="alert" className="text-sm text-destructive">
            {hostsError}
          </p>
        ) : null}
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          Machine
          <select
            aria-label="Machine"
            className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm text-foreground"
            value={hostId}
            disabled={hostsLoading || connectedHosts.length === 0}
            onChange={(event) => setHostId(event.target.value)}
          >
            {connectedHosts.length === 0 ? <option value="">No machines</option> : null}
            {connectedHosts.map((host) => (
              <option key={host.id} value={host.id} disabled={host.status !== "connected"}>
                {host.name}
                {host.status !== "connected" ? " · offline" : ""}
              </option>
            ))}
          </select>
        </label>

        <div
          className={`flex min-h-9 items-center gap-2 rounded-md border px-2 ${dropActive ? "border-primary bg-accent/50" : "border-border"}`}
          onDragOver={handleDragOver}
          onDragLeave={(event) => {
            if (
              !(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget)
            )
              setDropActive(false);
          }}
          onDrop={handleDrop}
        >
          <span className="shrink-0 text-xs text-muted-foreground">Path</span>
          {listing?.parent ? (
            <button
              type="button"
              className="shrink-0 rounded px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted"
              aria-label="Go to parent folder"
              onClick={() => void loadDirectory(hostId, listing.parent ?? undefined)}
            >
              Up
            </button>
          ) : null}
          {editingPath ? (
            <form
              className="flex min-w-0 flex-1 items-center gap-1"
              onSubmit={(event) => {
                event.preventDefault();
                if (hostId && pathDraft.trim()) void loadDirectory(hostId, pathDraft.trim());
              }}
            >
              <input
                autoFocus
                aria-label="Project folder path"
                className="h-7 min-w-0 flex-1 bg-transparent font-mono text-xs outline-none"
                value={pathDraft}
                onChange={(event) => setPathDraft(event.target.value)}
              />
              <button type="submit" className="rounded px-2 py-1 text-xs hover:bg-muted">
                Go
              </button>
            </form>
          ) : (
            <button
              type="button"
              className="min-w-0 flex-1 truncate text-left font-mono text-xs text-foreground"
              title={currentPath || "Choose a folder"}
              onClick={() => {
                setPathDraft(currentPath);
                setEditingPath(true);
              }}
            >
              {currentPath || "Choose a folder"}
            </button>
          )}
          {dropActive ? (
            <span className="shrink-0 text-xs text-primary">Drop to browse</span>
          ) : null}
          <button
            type="button"
            className="shrink-0 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted disabled:opacity-50"
            disabled={!currentPath}
            onClick={() => void copyCurrentPath()}
          >
            Copy
          </button>
        </div>

        {statusMessage ? (
          <p role="status" className="text-xs text-muted-foreground">
            {statusMessage}
          </p>
        ) : null}
        <div className="flex min-h-8 items-center gap-1">
          <input
            type="search"
            aria-label={searchMode === "repos" ? "Search recent repositories" : "Search folders"}
            className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2.5 text-sm outline-none focus:ring-1 focus:ring-ring"
            value={searchQuery}
            placeholder={
              searchMode === "repos" ? "Search recent repositories" : "Search folders here"
            }
            onChange={(event) => setSearchQuery(event.target.value)}
          />
          <button
            type="button"
            aria-pressed={searchMode === "repos"}
            className={`h-8 shrink-0 rounded-md px-2.5 text-xs ${searchMode === "repos" ? "bg-secondary text-secondary-foreground" : "text-muted-foreground hover:bg-muted"}`}
            onClick={() => {
              setSearchMode((mode) => (mode === "repos" ? "folders" : "repos"));
              setSearchQuery("");
            }}
          >
            Recent repos
          </button>
        </div>

        <section
          aria-label={searchMode === "repos" ? "Recent repositories" : "Folders"}
          className="min-h-24 flex-1 overflow-y-auto rounded-md border border-border"
        >
          {body}
        </section>

        <form
          className="flex flex-col gap-2 border-t border-border pt-3 sm:flex-row sm:items-end"
          onSubmit={handleCreate}
        >
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground">
            Project name
            <input
              required
              className="h-8 rounded-md border bg-background px-2.5 text-sm text-foreground"
              value={projectName}
              onChange={(event) => {
                projectNameTouched.current = true;
                setProjectName(event.target.value);
              }}
            />
          </label>
          <button
            type="submit"
            disabled={
              creating || directoryLoading || !currentPath || selectedHost?.status !== "connected"
            }
            className="h-8 shrink-0 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {creating ? "Adding…" : "Add project here"}
          </button>
        </form>
      </div>
    </main>
  );
}

function ProjectPickerPage(_props: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  return <ProjectPicker onProjectCreated={(id) => navigate.toProject(id)} />;
}

function ProjectPickerAction(_props: PluginNewThreadPanelProps) {
  const navigate = useBbNavigate();
  const composer = experimental_useActiveComposer();
  return (
    <ProjectPicker
      onProjectCreated={async (projectId) => {
        if (composer?.scope.kind === "new-thread") {
          await composer.setSelection({ projectId });
        } else {
          navigate.toCompose({ projectId, focusPrompt: true });
        }
      }}
    />
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "project-picker",
    title: "Project picker",
    icon: "FolderOpen",
    path: "project-picker",
    component: ProjectPickerPage,
    experimental_hideFromNavigation: true,
  });
  app.slots.experimental_newThreadPanelAction({
    id: "add-project",
    title: "Add project",
    icon: "FolderOpen",
    component: ProjectPickerAction,
    layout: "flush",
  });
  app.slots.sidebarFooterAction({
    id: "open-project-picker",
    title: "Add project",
    icon: "FolderPlus",
    run({ navigate }) {
      navigate.toPluginPanel("project-picker");
    },
  });
});
