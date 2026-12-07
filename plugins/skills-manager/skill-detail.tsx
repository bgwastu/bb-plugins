import { useEffect, useState, type MutableRefObject } from "react";
import { useBbNavigate, useSdk } from "@get-bb/plugin-sdk/app";
import { type Plugin, type Skill, providerLabel } from "./inventory.js";
import { buttonClass, errorClass, fieldClass, mutedClass, errorMessage } from "./styles.js";

export interface Workspace {
  projectId: string;
  environmentId: string | null;
}

export function SkillDetail({ skill, owner, origin, workspace, dirtyRef, onChange, onClose }: {
  skill: Skill;
  owner?: Plugin;
  origin: string;
  workspace: Workspace;
  /** Tells the panel whether leaving this skill would lose an unsaved draft. */
  dirtyRef: MutableRefObject<boolean>;
  onChange: () => void;
  onClose: () => void;
}) {
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const [content, setContent] = useState<{ content: string; revision: string } | null>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [path, setPath] = useState("SKILL.md");
  const [draft, setDraft] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [filesError, setFilesError] = useState("");
  const [readError, setReadError] = useState("");
  const [mutationError, setMutationError] = useState("");
  const [message, setMessage] = useState("");
  const { projectId, environmentId } = workspace;
  const skillId = skill.id;

  useEffect(() => {
    const controller = new AbortController();
    setFilesError("");
    void sdk.skills.listFiles({ projectId, environmentId, skillId, signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setFiles(result.files);
        setTruncated(result.truncated);
      })
      .catch((caught: unknown) => {
        if (!controller.signal.aborted) setFilesError(errorMessage(caught));
      });
    return () => controller.abort();
  }, [sdk, projectId, environmentId, skillId, retry]);

  useEffect(() => {
    const controller = new AbortController();
    setReadError("");
    setContent(null);
    void sdk.skills.getContent({ projectId, environmentId, skillId, path, signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setContent(result); })
      .catch((caught: unknown) => {
        if (!controller.signal.aborted) setReadError(errorMessage(caught));
      });
    return () => controller.abort();
  }, [sdk, projectId, environmentId, skillId, path, retry]);

  const dirty = draft !== null && draft !== content?.content;
  useEffect(() => {
    dirtyRef.current = dirty;
    return () => { dirtyRef.current = false; };
  }, [dirty, dirtyRef]);

  async function save(): Promise<void> {
    if (!skill.manageable || draft === null || !content || path !== "SKILL.md") return;
    setBusy(true);
    setMutationError("");
    setMessage("");
    try {
      const result = await sdk.skills.update({ ...workspace, skillId, content: draft, revision: content.revision });
      setContent({ content: draft, revision: result.revision });
      setDraft(null);
      setMessage("Skill saved.");
      onChange();
    } catch (caught) {
      setMutationError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function remove(): Promise<void> {
    if (!skill.manageable) return;
    setBusy(true);
    setMutationError("");
    setMessage("");
    try {
      await sdk.skills.remove({ ...workspace, skillId });
      onChange();
      onClose();
    } catch (caught) {
      setMutationError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Skill details" className="min-w-0 rounded-lg border bg-card">
      <div className="border-b p-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="break-words text-base font-semibold">{skill.name}</h2>
            <p className={mutedClass}>{origin}</p>
          </div>
          <button className={buttonClass} onClick={onClose}>Close</button>
        </div>
        {skill.description && <p className="mt-2 text-sm">{skill.description}</p>}
        <dl className="mt-2 grid gap-1.5 text-xs">
          <div><dt className="font-medium">Providers</dt>
            <dd className="mt-0.5 text-muted-foreground">
              {skill.providers.length ? skill.providers.map(providerLabel).join(", ") : "Managed by BB"}
            </dd>
          </div>
          <div><dt className="font-medium">Source file</dt>
            <dd className="mt-0.5 break-all font-mono text-muted-foreground">{skill.filePath}</dd>
          </div>
        </dl>
        {owner && (
          <button className={`${buttonClass} mt-3`}
            onClick={() => navigate.experimental_toSettings({ section: "plugins" })}
          >
            Manage BB plugins
          </button>
        )}
      </div>

      <div className="space-y-2 p-2.5">
        <label className="block space-y-1 text-xs font-medium">
          File
          <select className={fieldClass} value={path}
            disabled={draft !== null || busy}
            onChange={(event) => setPath(event.target.value)}
          >
            {[...new Set(["SKILL.md", ...files])].map((file) => <option key={file}>{file}</option>)}
          </select>
        </label>
        {truncated && <p className={mutedClass}>BB returned a partial file list.</p>}
        {filesError && <p role="alert" className={errorClass}>{filesError}</p>}
        {readError && <p role="alert" className={errorClass}>{readError}</p>}
        {(filesError || readError) &&
          <button className={buttonClass} onClick={() => setRetry((n) => n + 1)}>Retry loading</button>}
        {!content && !readError && <p role="status" className={mutedClass}>Loading file…</p>}
        {draft !== null ? (
          <textarea aria-label="Edit SKILL.md" className={`${fieldClass} min-h-72 resize-y font-mono`}
            value={draft} disabled={busy} onChange={(event) => setDraft(event.target.value)} />
        ) : content && (
          <pre aria-label={path} className="max-h-[34rem] overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/45 p-3 font-mono text-xs leading-relaxed">
            {content.content}
          </pre>
        )}
        {mutationError && <p role="alert" className={errorClass}>{mutationError}</p>}
        {message && <p role="status" className={mutedClass}>{message}</p>}

        {draft !== null ? (
          <div className="flex flex-wrap gap-2">
            <button className={buttonClass} disabled={busy || draft === content?.content} onClick={() => void save()}>
              {busy ? "Saving…" : "Save changes"}
            </button>
            <button className={buttonClass} disabled={busy}
              onClick={() => { setDraft(null); setMutationError(""); setRetry((n) => n + 1); }}
            >Discard draft</button>
          </div>
        ) : skill.manageable ? (
          <div className="flex flex-wrap gap-2">
            <button className={buttonClass} disabled={!content || path !== "SKILL.md" || confirmRemove}
              onClick={() => { if (content) setDraft(content.content); }}
            >Edit SKILL.md</button>
            <button className={`${buttonClass} text-destructive`} disabled={confirmRemove}
              onClick={() => setConfirmRemove(true)}
            >Remove skill</button>
          </div>
        ) : <p className={mutedClass}>Read-only · {origin}</p>}

        {confirmRemove && (
          <div className="space-y-2 rounded-md border p-3">
            <p className="text-sm">Remove {skill.name} and its files from this source?</p>
            <div className="flex flex-wrap gap-2">
              <button className={`${buttonClass} text-destructive`} disabled={busy} onClick={() => void remove()}>
                {busy ? "Removing…" : "Confirm removal"}
              </button>
              <button className={buttonClass} disabled={busy} onClick={() => { setConfirmRemove(false); setMutationError(""); }}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
