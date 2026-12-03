import { useEffect, useState, type FormEvent } from "react";
import { useSdk, type PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";
import { buttonClass, errorClass, fieldClass, mutedClass, errorMessage } from "./styles.js";

type Results = Awaited<ReturnType<PluginBrowserBbSdk["skills"]["registry"]["search"]>>;
type RegistrySkill = Results["skills"][number];

export function Registry({ installed, onInstalled }: { installed: ReadonlySet<string>; onInstalled: () => void }) {
  const { skills: { registry } } = useSdk();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState({ text: "", page: 0 });
  const [results, setResults] = useState<Results | null>(null);
  const [selected, setSelected] = useState<RegistrySkill | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [justInstalled, setJustInstalled] = useState<string[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    setResults(null);
    setSelected(null);
    setError("");
    void registry.search({ query: query.text || undefined, page: query.page, perPage: 20, signal: controller.signal })
      .then((found) => { if (!controller.signal.aborted) setResults(found); })
      .catch((caught: unknown) => { if (!controller.signal.aborted) setError(errorMessage(caught)); });
    return () => controller.abort();
  }, [registry, query]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    setPreview(null);
    setPreviewError("");
    void registry.detail({ source: selected.source, skillId: selected.skillId, signal: controller.signal })
      .then((detail) => {
        if (controller.signal.aborted) return;
        const file = detail.files?.find((file) => file.path.split("/").at(-1) === "SKILL.md");
        if (file) setPreview(file.contents);
        else setPreviewError("The registry did not return a SKILL.md preview.");
      })
      .catch((caught: unknown) => { if (!controller.signal.aborted) setPreviewError(errorMessage(caught)); });
    return () => controller.abort();
  }, [registry, selected]);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setQuery({ text: search.trim(), page: 0 });
  }

  async function install(skill: RegistrySkill): Promise<void> {
    setBusy(true);
    setError("");
    try {
      await registry.install({ registrySkillId: skill.id });
      setJustInstalled((ids) => [...ids, skill.id]);
      onInstalled();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  const hasNext = results?.pagination.hasMore ?? false;
  const isInstalled = selected && (installed.has(selected.id) || justInstalled.includes(selected.id));

  return (
    <div className="space-y-4">
      <form className="flex gap-2" onSubmit={submit}>
        <input className={fieldClass} aria-label="Search skills.sh" placeholder="Search skills.sh"
          value={search} onChange={(event) => setSearch(event.target.value)} />
        <button className={buttonClass} disabled={busy}>Search</button>
      </form>
      {error && <p role="alert" className={errorClass}>{error}</p>}
      {!results && !error && <p role="status" className={mutedClass}>Loading registry…</p>}
      {results?.skills.length === 0 && <p className={mutedClass}>No skills match this search.</p>}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="min-w-0 space-y-3">
          {results && results.skills.length > 0 && (
            <ul className="divide-y rounded-lg border">
              {results.skills.map((skill) => (
                <li key={skill.id}>
                  <button className="w-full px-3 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-muted"
                    aria-pressed={selected?.id === skill.id} disabled={busy}
                    onClick={() => {
                      if (selected?.id === skill.id) return;
                      setPreview(null);
                      setSelected(skill);
                    }}
                  >
                    <span className="block break-words text-sm font-medium">{skill.name}</span>
                    <span className="block break-all text-xs text-muted-foreground">{skill.source}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {results && (query.page > 0 || hasNext) && (
            <div className="flex items-center justify-between">
              <button className={buttonClass} disabled={busy || query.page === 0}
                onClick={() => setQuery({ ...query, page: query.page - 1 })}>Previous</button>
              <span className={mutedClass}>Page {query.page + 1}</span>
              <button className={buttonClass} disabled={busy || !hasNext}
                onClick={() => setQuery({ ...query, page: query.page + 1 })}>Next</button>
            </div>
          )}
        </div>
        {selected && (
          <section aria-label="Registry skill preview" className="min-w-0 space-y-3 rounded-lg border bg-card p-4">
            <div>
              <h2 className="break-words text-base font-semibold">{selected.name}</h2>
              <p className={mutedClass}>{selected.source}</p>
            </div>
            {previewError && <p role="alert" className={errorClass}>{previewError}</p>}
            {!preview && !previewError && <p role="status" className={mutedClass}>Loading preview…</p>}
            {preview && <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/45 p-3 font-mono text-xs">{preview}</pre>}
            <button className={buttonClass} disabled={busy || isInstalled || preview === null}
              onClick={() => void install(selected)}
            >{isInstalled ? "Installed" : busy ? "Installing…" : "Install for BB user"}</button>
          </section>
        )}
      </div>
    </div>
  );
}
