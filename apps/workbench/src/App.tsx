import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  type ActiveCampaign,
  type AgentTrace,
  type BurrowResult,
  type CompoundDropResult,
  type DiscoveryHit,
  type DiscoveryResult,
  type DropResult,
  type FrontierResult,
  type GoldenReport,
  type Health,
  type TribunalResult,
} from "./api";

/** Browsers expose the path inside a picked or dropped folder as webkitRelativePath; a lone file has none. */
function relativePath(file: File): string {
  const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
  return relative && relative.length > 0 ? relative : file.name;
}
import { samples } from "./samples";
import { edgesOnPath, shortestPath } from "./graph-path";
import { analyzeMap, buildMapPoints, filterByYears, frameFor, graticule, projectPoint } from "./map";
import { analyzeTimeline, buildTimeline, selectionFromTimeline } from "./timeline";
import { formatKm } from "@rabbit-hole/ingest";
import type { AsOf, Claim, Dossier, GlobalSearchHit, GraphDiff, IntakeReport, Investigation, SearchHit, Selection, ViewId } from "./types";

const emptyAsOf: AsOf = { recordedAt: "", validTime: "" };

/** True while the workbench is showing the ledger as it stood at an earlier moment or valid time. */
function isFramed(frame: AsOf): boolean {
  return Boolean(frame.recordedAt || frame.validTime);
}

function frameLabel(frame: AsOf): string {
  return [frame.recordedAt ? `what was recorded by ${frame.recordedAt.replace("T", " ")}` : "", frame.validTime ? `what was valid on ${frame.validTime}` : ""]
    .filter(Boolean)
    .join(", ");
}

/**
 * One campaign launched from this workbench: what it is working on while it runs, and what it
 * measured when it finished. It is shown above whichever view is open, so the result arrives where
 * the person is instead of at the bottom of the Agents view.
 */
type Run = {
  kind: "burrow" | "tribunal" | "frontier";
  investigationId: string;
  investigationTitle: string;
  subjectId: string | null;
  label: string;
  startedAt: number;
  state: "running" | "done" | "failed";
  summary: string;
  facts: string[];
  traces: AgentTrace[];
};

const RUN_NAMES: Record<Run["kind"], string> = { burrow: "Burrow", tribunal: "Tribunal", frontier: "Frontier pass" };

export function App() {
  const [investigations, setInvestigations] = useState<Investigation[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [dossier, setDossier] = useState<Dossier | null>(null);
  const [view, setView] = useState<ViewId>("dossier");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [asOf, setAsOf] = useState<AsOf>(emptyAsOf);
  const [status, setStatus] = useState("Ledger ready.");
  const [health, setHealth] = useState<Health | null>(null);
  const [command, setCommand] = useState("");
  const [graphSince, setGraphSince] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [draftTitle, setDraftTitle] = useState("");
  const [draftUrl, setDraftUrl] = useState("");
  const [draftUrls, setDraftUrls] = useState("");
  const [dragging, setDragging] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  // Answers arrive after the person may have moved on. These hold what is on screen now, so a late
  // reply is checked against the present investigation and frame, not the ones it was asked under.
  const currentIdRef = useRef<string | null>(null);
  const asOfRef = useRef<AsOf>(emptyAsOf);
  currentIdRef.current = currentId;
  asOfRef.current = asOf;
  // Set in the same tick as the click, before any render, so a double click cannot pass twice.
  const launchLock = useRef(false);
  const busy = run?.state === "running";

  function switchTo(id: string | null) {
    currentIdRef.current = id;
    setCurrentId(id);
  }

  async function loadInvestigations(selectId?: string) {
    const list = await api.investigations();
    setInvestigations(list);
    const next = selectId ?? currentIdRef.current ?? list[0]?.id ?? null;
    switchTo(next);
    return next;
  }

  async function openDossier(id: string, frame: AsOf = asOfRef.current) {
    const next = await api.dossier(id, frame);
    // A reply for an investigation or a frame the person has since left is not shown.
    const now = asOfRef.current;
    if (id !== currentIdRef.current || frame.recordedAt !== now.recordedAt || frame.validTime !== now.validTime) return next;
    setDossier(next);
    setInvestigations((current) => current.map((item) => (item.id === id ? next.investigation : item)));
    return next;
  }

  /**
   * Takes the dossier an action answered with. Every action answers with the present ledger, so
   * while a time-travel frame is set the frame is read again instead: the view stays where the
   * person put it. Returns what to add to the status line when the view was held.
   */
  function acceptDossier(next: Dossier | null | undefined): string {
    if (!next || next.investigation.id !== currentIdRef.current) return "";
    const frame = asOfRef.current;
    if (isFramed(frame)) {
      openDossier(next.investigation.id, frame).catch((error: unknown) => setStatus(message(error)));
      return ` The view is held at ${frameLabel(frame)}; press Now for the present.`;
    }
    setDossier(next);
    setInvestigations((current) => current.map((item) => (item.id === next.investigation.id ? next.investigation : item)));
    return "";
  }

  /**
   * Starts one campaign. Only one runs from this workbench at a time: every launch control is
   * disabled while it does, and a second call in the same tick is turned away here.
   */
  function launch<T extends { dossier: Dossier }>(
    spec: { kind: Run["kind"]; subjectId: string | null; label: string },
    start: (investigationId: string) => Promise<T>,
    report: (result: T) => { summary: string; facts: string[]; traces: AgentTrace[] },
  ) {
    if (!dossier) return;
    if (launchLock.current) {
      setStatus("A campaign started from this workbench is still running. Wait for it, or terminate it, before starting another.");
      return;
    }
    launchLock.current = true;
    const investigationId = dossier.investigation.id;
    const started: Run = {
      ...spec,
      investigationId,
      investigationTitle: dossier.investigation.title,
      startedAt: Date.now(),
      state: "running",
      summary: "",
      facts: [],
      traces: [],
    };
    setRun(started);
    setStatus(`${RUN_NAMES[spec.kind]} is running. Its steps are written to the ledger as they happen.`);
    start(investigationId)
      .then((result) => {
        const done = report(result);
        setRun({ ...started, state: "done", ...done });
        setStatus(`${done.summary}${acceptDossier(result.dossier)}`);
      })
      .catch((error: unknown) => {
        setRun({ ...started, state: "failed", summary: message(error) });
        setStatus(message(error));
        // Steps written before the failure are on the ledger; show them.
        if (investigationId === currentIdRef.current) openDossier(investigationId).catch(() => undefined);
      })
      .finally(() => {
        launchLock.current = false;
      });
  }

  function launchBurrow(subjectId: string, label: string, objective?: string) {
    launch(
      { kind: "burrow", subjectId, label: objective ? `${clip(objective, 90)} (fork on ${clip(label, 50)})` : label },
      (investigationId) => api.burrow(investigationId, subjectId, objective),
      (result) => ({ summary: burrowSummary(result), facts: burrowFacts(result), traces: result.traces }),
    );
  }

  function launchTribunal(claimId: string, label: string) {
    launch(
      { kind: "tribunal", subjectId: claimId, label },
      (investigationId) => api.tribunal(investigationId, claimId),
      (result) => ({ summary: tribunalStatus(result), facts: tribunalFacts(result), traces: result.traces }),
    );
  }

  function launchFrontier() {
    launch(
      { kind: "frontier", subjectId: null, label: "watches, cited sources and open questions" },
      (investigationId) => api.frontier(investigationId),
      (result) => ({ summary: frontierSummary(result), facts: frontierFacts(result), traces: result.traces }),
    );
  }

  /** What a subject id is called in the open dossier, for the run panel. */
  function labelOf(subjectId: string): string {
    return (
      dossier?.claims.find((item) => item.id === subjectId)?.text ??
      dossier?.entities.find((item) => item.id === subjectId)?.name ??
      dossier?.artifacts.find((item) => item.id === subjectId)?.title ??
      subjectId
    );
  }

  useEffect(() => {
    loadInvestigations().catch((error: unknown) => setStatus(message(error)));
    api
      .health()
      .then((next) => {
        setHealth(next);
        const lanes = next.lanes.length > 0 ? `${new Set(next.lanes.map((lane) => lane.model)).size} model lane(s)` : `Model ${next.model}`;
        setStatus(
          !next.model
            ? next.detail
            : next.reachable
              ? `${lanes} ready · contract ${next.contract}.`
              : `${lanes} configured but NOT all reachable: ${next.detail}`,
        );
      })
      .catch(() => undefined);
    // Initial load only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!currentId) {
      setDossier(null);
      return;
    }
    openDossier(currentId, asOf).catch((error: unknown) => setStatus(message(error)));
    // Reload when the investigation or the as-of frame changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, asOf.recordedAt, asOf.validTime]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const next: Record<string, ViewId> = {
        g: "graph",
        i: "inspector",
        d: "dossier",
        s: "search",
        t: "timeline",
        m: "map",
        l: "lab",
      };
      const viewId = next[event.key.toLowerCase()];
      if (viewId) setView(viewId);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function createInvestigation(title: string) {
    const created = await api.create(title.trim() || "Untitled investigation");
    setInvestigations((current) => [created, ...current]);
    // A new investigation does not exist at an earlier recorded moment, so it opens in the present.
    asOfRef.current = emptyAsOf;
    setAsOf(emptyAsOf);
    switchTo(created.id);
    setSelection(null);
    setView("dossier");
    setStatus(`Opened “${created.title}”.`);
  }

  /**
   * After a single drop: show the dossier and select the artifact the ledger says holds the bytes.
   * For a duplicate that is the artifact already held, not the newest one in the list.
   */
  function showDrop(dropped: DropResult, label: string) {
    const held = acceptDossier(dropped.dossier);
    setView("inspector");
    setSelection(dropped.result.tombstoned ? null : { kind: "artifact", id: dropped.result.artifactId });
    setStatus(
      `${
        dropped.result.tombstoned
          ? `${label} is already on the ledger but tombstoned. Nothing was added; restore it from the Dossier view.`
          : dropped.result.duplicate
            ? `${label} is already held; nothing new was recorded. Showing the held artifact.`
            : `Preserved ${label}. ${dropped.result.claimIds.length} claims anchored.`
      }${held}`,
    );
  }

  /**
   * One file is preserved as one artifact. A ZIP, or several files carrying relative paths, is a
   * compound drop: a manifest artifact citing one artifact per readable file. Several loose files
   * are each preserved on their own.
   */
  async function preserveFiles(files: { file: File; path: string }[]) {
    if (!currentId) {
      setStatus("Open an investigation before dropping files.");
      return;
    }
    const validFrom = asOf.validTime || null;
    const showCompound = (result: CompoundDropResult, label: string) => {
      const held = acceptDossier(result.dossier);
      setSelection({ kind: "artifact", id: result.manifest.artifactId });
      setView("inspector");
      const claims = result.filed.reduce((sum, item) => sum + item.claims, 0);
      setStatus(`Compound drop ${label}: ${result.filed.length} file(s) filed with ${claims} anchored claims, ${result.skipped.length} skipped. The manifest lists each.${held}`);
    };
    try {
      if (files.length === 1 && !files[0]!.path.includes("/")) {
        const { file } = files[0]!;
        const dropped = await api.dropFile(currentId, file, validFrom);
        if ("manifest" in dropped) showCompound(dropped, file.name);
        else showDrop(dropped, file.name);
        return;
      }
      if (files.every((entry) => !entry.path.includes("/"))) {
        const loose = await api.dropFiles(currentId, files.map((entry) => entry.file), validFrom);
        const frame = acceptDossier(loose.dossier);
        setView("inspector");
        if (loose.files[0]) setSelection({ kind: "artifact", id: loose.files[0].artifactId });
        const held = loose.files.filter((item) => item.duplicate).length;
        setStatus(
          `Preserved ${loose.files.length - held} of ${files.length} files${held ? `; ${held} already held` : ""}${
            loose.skipped[0] ? `; ${loose.skipped.length} refused: ${loose.skipped[0].name}: ${loose.skipped[0].reason}` : ""
          }.${frame}`,
        );
        return;
      }
      const root = files[0]!.path.split("/")[0] || "directory";
      showCompound(await api.dropDirectory(currentId, files, root, validFrom), root);
    } catch (error) {
      setStatus(message(error));
    }
  }

  async function fileFragment(input: { title: string; text: string; validFrom: string | null }) {
    if (!currentId) {
      const created = await api.create("Untitled investigation");
      setInvestigations((current) => [created, ...current]);
      switchTo(created.id);
      showDrop(await api.dropText(created.id, input), input.title);
      return;
    }
    showDrop(await api.dropText(currentId, input), input.title);
  }

  async function onCommand(value: string) {
    const trimmed = value.trim();
    const lower = trimmed.toLowerCase();
    setCommand("");
    if (!trimmed) return;
    if (lower === "graph" || lower === "g") return setView("graph");
    if (lower === "inspector" || lower === "i") return setView("inspector");
    if (lower === "dossier" || lower === "d") return setView("dossier");
    if (lower === "search" || lower === "s") return setView("search");
    if (lower === "timeline" || lower === "t") return setView("timeline");
    if (lower === "map" || lower === "m") return setView("map");
    if (lower === "lab" || lower === "l") return setView("lab");
    if (lower.startsWith("new ")) return createInvestigation(trimmed.slice(4));
    if (lower === "new") return createInvestigation("Untitled investigation");
    if (lower === "export" && currentId) {
      const archive = await api.exportArchive(currentId);
      download(`rabbit-hole-${currentId}.json`, JSON.stringify(archive, null, 2));
      setStatus("Exported the investigation. The file is the event log plus the current dossier.");
      return;
    }
    if (lower === "contested") {
      setView("search");
      setCommand("status:contested");
      return;
    }
    const changed = /^changed(?:\s+(\d+)\s*([dhm]))?$/.exec(lower);
    if (changed) {
      const amount = Number(changed[1] ?? "30");
      const unit = changed[2] ?? "d";
      const ms = amount * (unit === "d" ? 86_400_000 : unit === "h" ? 3_600_000 : 60_000);
      setGraphSince(new Date(Date.now() - ms).toISOString());
      setView("graph");
      setStatus(`Showing what changed in the graph during the last ${amount}${unit}.`);
      return;
    }
    if (lower === "questions") {
      setView("dossier");
      setStatus("Open questions are claims still contested, contradicted, hypothetical, or unmerged.");
      return;
    }
    if ((lower === "compare" || lower === "echoes") && dossier) {
      setView("dossier");
      const titles = [...new Set(dossier.echoes.map((echo) => echo.otherInvestigationTitle))];
      const disagreements = dossier.echoes.filter((echo) => echo.disagreement).length;
      setStatus(
        dossier.echoes.length === 0
          ? "No other investigation shares bytes, names, or propositions with this one."
          : `${dossier.echoes.length} echoes across ${titles.join(", ")}; ${disagreements} labeled differently there.`,
      );
      setTimeout(() => document.getElementById("echoes")?.scrollIntoView({ block: "start" }), 0);
      return;
    }
    if (lower === "agents") return setView("agents");
    if (lower === "frontier" && currentId) {
      launchFrontier();
      return;
    }
    if (lower === "trace" && selection?.kind === "claim" && dossier) {
      const claim = dossier.claims.find((item) => item.id === selection.id);
      if (claim) {
        setSelection({ kind: "artifact", id: claim.artifactId });
        setView("inspector");
        setStatus("Jumped to the anchor artifact for this claim.");
      }
      return;
    }
    if (lower === "secondary") {
      setView("search");
      setCommand("status:source_documented");
      setStatus("Showing claims that stop at a single documented source.");
      return;
    }
    if (lower.startsWith("burrow ") && currentId && dossier) {
      const query = trimmed.slice(7).trim().toLowerCase();
      const claim = dossier.claims.find((item) => item.text.toLowerCase().includes(query));
      if (!claim) {
        setStatus("No claim matched that burrow query.");
        return;
      }
      launchBurrow(claim.id, claim.text);
      return;
    }
    if (lower.startsWith("rename ") && currentId) {
      const title = trimmed.slice(7).trim();
      const updated = await api.retitle(currentId, title);
      setInvestigations((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      if (dossier) setDossier({ ...dossier, investigation: updated });
      setStatus(`Retitled to “${updated.title}”. The previous title stays in the log.`);
      return;
    }
    setView("search");
    setStatus(`Search “${trimmed}”.`);
    setCommand(trimmed);
  }

  return (
    <div className="shell">
      <header className="top">
        <div className="mark">
          <span>RABBIT//HOLE</span>
          <small>FOUNDATION</small>
        </div>
        <form
          className="command"
          onSubmit={(event) => {
            event.preventDefault();
            onCommand(command).catch((error: unknown) => setStatus(message(error)));
          }}
        >
          <label htmlFor="command">Command</label>
          <input
            id="command"
            value={command}
            placeholder="graph, changed 30d, compare, trace, burrow <phrase>, frontier, agents, secondary, new <title>"
            onChange={(event) => setCommand(event.target.value)}
          />
        </form>
        <div className="asof">
          <label>
            Valid time
            <input
              type="date"
              value={asOf.validTime}
              onChange={(event) => setAsOf((current) => ({ ...current, validTime: event.target.value }))}
            />
          </label>
          <label>
            Recorded at
            <input
              type="datetime-local"
              value={asOf.recordedAt}
              onChange={(event) => setAsOf((current) => ({ ...current, recordedAt: event.target.value }))}
            />
          </label>
          <button type="button" onClick={() => setAsOf(emptyAsOf)}>
            Now
          </button>
        </div>
      </header>

      <aside className="rail">
        <div className="rail-head">
          <h2>Investigations</h2>
          <button type="button" onClick={() => createInvestigation("Untitled investigation").catch((error: unknown) => setStatus(message(error)))}>
            Open
          </button>
        </div>
        <ul className="investigation-list">
          {investigations.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className={item.id === currentId ? "selected" : ""}
                onClick={() => {
                  switchTo(item.id);
                  setSelection(null);
                }}
              >
                <strong>{item.title}</strong>
                <span>{item.openedAt.slice(0, 10)}</span>
              </button>
            </li>
          ))}
          {investigations.length === 0 && <li className="empty">No investigations yet.</li>}
        </ul>

        <form
          className={dragging ? "drop dragging" : "drop"}
          onSubmit={(event) => {
            event.preventDefault();
            const text = draft.trim();
            if (!text) return;
            fileFragment({
              title: draftTitle.trim() || "Text fragment",
              text: draft,
              validFrom: asOf.validTime || null,
            })
              .then(() => {
                setDraft("");
                setDraftTitle("");
              })
              .catch((error: unknown) => setStatus(message(error)));
          }}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            const dropped = [...event.dataTransfer.files].map((file) => ({ file, path: relativePath(file) }));
            if (dropped.length === 0) return;
            void preserveFiles(dropped);
          }}
        >
          <h2>Drop</h2>
          <input
            aria-label="Fragment title"
            placeholder="Fragment title"
            value={draftTitle}
            onChange={(event) => setDraftTitle(event.target.value)}
          />
          <textarea
            aria-label="Fragment text"
            placeholder="Paste a fragment. The original is hashed and kept. Claims stay tied to the passage."
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <input
            aria-label="Source URL"
            placeholder="https://example.com/page (preserved snapshot)"
            value={draftUrl}
            onChange={(event) => setDraftUrl(event.target.value)}
          />
          <textarea
            aria-label="URL batch"
            placeholder="One URL per line (compound DROP, max 12)"
            value={draftUrls}
            onChange={(event) => setDraftUrls(event.target.value)}
            rows={3}
          />
          <div className="drop-actions">
            <button type="submit">File fragment</button>
            <button
              type="button"
              disabled={!draftUrls.trim() || !currentId}
              onClick={() => {
                if (!currentId) return;
                const urls = draftUrls
                  .split(/\n+/)
                  .map((line) => line.trim())
                  .filter(Boolean);
                api
                  .dropUrls(currentId, urls, asOf.validTime || null)
                  .then((batch) => {
                    const held = acceptDossier(batch.dossier);
                    setView("inspector");
                    const first = batch.results.find((item) => item.ok);
                    if (first?.ok) setSelection({ kind: "artifact", id: first.artifactId });
                    // What failed stays in the box with its reason in the status line, to be corrected and retried.
                    const failed = batch.results.flatMap((item) => (item.ok ? [] : [item]));
                    setDraftUrls(failed.map((item) => item.url).join("\n"));
                    setStatus(
                      `Preserved ${batch.results.length - failed.length} of ${batch.results.length} URL snapshots.${
                        failed[0] ? ` ${failed.length} not preserved; ${failed[0].url}: ${failed[0].message}` : ""
                      }${held}`,
                    );
                  })
                  .catch((error: unknown) => setStatus(message(error)));
              }}
            >
              Fetch URL batch
            </button>
            <button
              type="button"
              disabled={!draftUrl.trim() || !currentId}
              onClick={() => {
                if (!currentId) return;
                const url = draftUrl.trim();
                api
                  .dropUrl(currentId, url, asOf.validTime || null)
                  .then((dropped) => {
                    showDrop(dropped, `snapshot of ${url}`);
                    setDraftUrl("");
                  })
                  .catch((error: unknown) => setStatus(message(error)));
              }}
            >
              Fetch URL
            </button>
            <label className="file">
              Upload
              <input
                type="file"
                multiple
                onChange={(event) => {
                  const picked = [...(event.target.files ?? [])].map((file) => ({ file, path: relativePath(file) }));
                  event.target.value = "";
                  if (picked.length > 0) void preserveFiles(picked);
                }}
              />
            </label>
            <label className="file" title="A directory is filed as one compound drop: a manifest plus one artifact per readable file. ZIP archives work the same way through Upload.">
              Upload folder
              <input
                type="file"
                multiple
                aria-label="Upload folder"
                ref={(node) => {
                  if (node) node.setAttribute("webkitdirectory", "");
                }}
                onChange={(event) => {
                  const picked = [...(event.target.files ?? [])].map((file) => ({ file, path: relativePath(file) }));
                  event.target.value = "";
                  if (picked.length > 0) void preserveFiles(picked);
                }}
              />
            </label>
          </div>
          <div className="samples">
            <button
              type="button"
              onClick={() =>
                fileFragment(samples.memo).catch((error: unknown) => setStatus(message(error)))
              }
            >
              File Northline memo
            </button>
            <button
              type="button"
              onClick={() => fileFragment(samples.log).catch((error: unknown) => setStatus(message(error)))}
            >
              File Harbor log
            </button>
          </div>
        </form>
      </aside>

      <main className="stage">
        <nav className="views" aria-label="Workbench views">
          {(
            [
              ["dossier", "Dossier"],
              ["inspector", "Inspector"],
              ["graph", "Graph"],
              ["search", "Search"],
              ["timeline", "Timeline"],
              ["map", "Map"],
              ["lab", "Hypotheses"],
              ["agents", "Agents"],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" className={view === id ? "active" : ""} onClick={() => setView(id)}>
              {label}
            </button>
          ))}
        </nav>
        {isFramed(asOf) && (
          <p className="frame-note" role="status">
            Time travel: showing {frameLabel(asOf)}. Anything you do is recorded now and does not change this view.{" "}
            <button type="button" className="link" onClick={() => setAsOf(emptyAsOf)}>
              Return to now
            </button>
          </p>
        )}
        {run && (
          <RunPanel
            run={run}
            here={run.investigationId === currentId}
            onOpenSubject={() => {
              if (!run.subjectId || !dossier) return;
              const kind = dossier.artifacts.some((item) => item.id === run.subjectId)
                ? "artifact"
                : dossier.entities.some((item) => item.id === run.subjectId)
                  ? "entity"
                  : "claim";
              setSelection({ kind, id: run.subjectId });
              setView("inspector");
            }}
            onOpenInvestigation={() => {
              switchTo(run.investigationId);
              setSelection(null);
            }}
            onAgents={() => setView("agents")}
            onDismiss={() => setRun(null)}
          />
        )}
        {!currentId || !dossier ? (
          <section className="blank">
            <p>Open an investigation, then file a fragment.</p>
            <p>Agents investigate through tools. The ledger keeps the trace, and rules assign the labels.</p>
          </section>
        ) : view === "graph" ? (
          <GraphView
            key={dossier.investigation.id}
            dossier={dossier}
            asOf={asOf}
            since={graphSince}
            selection={selection}
            onSelect={setSelection}
            onOpen={(next) => {
              setSelection(next);
              setView("inspector");
            }}
          />
        ) : view === "inspector" ? (
          <Inspector
            key={dossier.investigation.id}
            dossier={dossier}
            selection={selection}
            busy={busy}
            onSelect={setSelection}
            onInvestigate={(subjectId) => launchBurrow(subjectId, labelOf(subjectId))}
            onWatch={(subjectId) => {
              api
                .addWatch(dossier.investigation.id, subjectId)
                .then((next) => setStatus(`Subject added to Frontier watch list.${acceptDossier(next)}`))
                .catch((error: unknown) => setStatus(message(error)));
            }}
            onTribunal={(claimId) => launchTribunal(claimId, labelOf(claimId))}
            onTombstone={(targetId, targetKind) => {
              api
                .tombstone(dossier.investigation.id, targetId, targetKind)
                .then((next) => {
                  const held = acceptDossier(next);
                  setSelection(null);
                  setStatus(`Tombstoned. The record left the view and stays in the log; restore it from the Dossier view.${held}`);
                })
                .catch((error: unknown) => setStatus(message(error)));
            }}
            onContradict={(claimId, otherClaimId) => {
              api
                .contradict(dossier.investigation.id, claimId, otherClaimId)
                .then((next) => setStatus(`Contradiction recorded. Both claims are now contested.${acceptDossier(next)}`))
                .catch((error: unknown) => setStatus(message(error)));
            }}
          />
        ) : view === "map" ? (
          <MapView
            key={dossier.investigation.id}
            dossier={dossier}
            onSelect={(kind, id) => {
              setSelection({ kind, id });
              setView("inspector");
            }}
          />
        ) : view === "lab" ? (
          <HypothesisLabView
            dossier={dossier}
            busy={busy}
            onSave={(hypothesisId, falsificationCriteria, supportClaimIds) => {
              api
                .refineHypothesis(dossier.investigation.id, hypothesisId, { falsificationCriteria, supportClaimIds })
                .then((next) => setStatus(`Hypothesis lab entry saved on the ledger.${acceptDossier(next)}`))
                .catch((error: unknown) => setStatus(message(error)));
            }}
            onExamine={(claimId) => launchTribunal(claimId, labelOf(claimId))}
            onSelect={(selection) => {
              setSelection(selection);
              setView("inspector");
            }}
          />
        ) : view === "timeline" ? (
          <TimelineView
            dossier={dossier}
            onSelect={(event) => {
              const next = selectionFromTimeline(event);
              if (next) {
                setSelection(next);
                setView("inspector");
              }
            }}
            onGraph={(event) => {
              const next = selectionFromTimeline(event);
              if (next) {
                setSelection(next);
                setView("graph");
              }
            }}
          />
        ) : view === "agents" ? (
          <AgentsView
            key={dossier.investigation.id}
            dossier={dossier}
            modelNote={status}
            health={health}
            busy={busy}
            onInvestigate={(subjectId, objective) => launchBurrow(subjectId, labelOf(subjectId), objective)}
            onTribunal={(claimId) => launchTribunal(claimId, labelOf(claimId))}
            onFrontier={launchFrontier}
            onScheduleSaved={(next) => setStatus(`Frontier revisit scheduled on the ledger.${acceptDossier(next)}`)}
            onRaiseBudget={(limit) => {
              api
                .raiseBudget(dossier.investigation.id, limit)
                .then(() => openDossier(dossier.investigation.id))
                .then(() => setStatus(`Ledger cap raised to ${limit} operations.`))
                .catch((error: unknown) => setStatus(message(error)));
            }}
            onSelectSubject={(subjectId) => {
              const kind = dossier.artifacts.some((item) => item.id === subjectId)
                ? "artifact"
                : dossier.entities.some((item) => item.id === subjectId)
                  ? "entity"
                  : "claim";
              setSelection({ kind, id: subjectId });
              setView("inspector");
            }}
            onPolicy={(input) => {
              api
                .setFrontierPolicy(dossier.investigation.id, input)
                .then((next) => {
                  const policy = next.frontierPolicy;
                  setStatus(
                    `Contract recorded: fetch ${policy.autoFetch ? "auto" : "ask"}, burrow ${policy.autoBurrow ? "auto" : "ask"}, hosts ${policy.allowedHosts.length ? policy.allowedHosts.join(", ") : "any"}, ${policy.maxTurnsPerPass} turns/pass.${acceptDossier(next)}`,
                  );
                })
                .catch((error: unknown) => setStatus(message(error)));
            }}
          />
        ) : view === "search" ? (
          <SearchView
            investigationId={dossier.investigation.id}
            asOf={asOf}
            initialQuery={command.startsWith("status:") ? "" : command}
            initialStatus={command.startsWith("status:") ? command.slice("status:".length) : ""}
            onSelect={(next) => {
              setSelection(next);
              setView("inspector");
            }}
          />
        ) : (
          <DossierView
            dossier={dossier}
            onSelect={(next) => {
              setSelection(next);
              setView("inspector");
            }}
            onExport={() => {
              api
                .exportArchive(dossier.investigation.id)
                .then((archive) => {
                  download(`rabbit-hole-${dossier.investigation.id}.json`, JSON.stringify(archive, null, 2));
                  setStatus("Exported the investigation.");
                })
                .catch((error: unknown) => setStatus(message(error)));
            }}
            onMerge={(entityIds, label) => {
              api
                .merge(dossier.investigation.id, entityIds, label)
                .then((next) => setStatus(`Merged ${label}. Both entities remain in the log.${acceptDossier(next)}`))
                .catch((error: unknown) => setStatus(message(error)));
            }}
            onSplit={(mergeId) => {
              api
                .split(dossier.investigation.id, mergeId)
                .then((next) => setStatus(`Split the merge. The identities are candidates again.${acceptDossier(next)}`))
                .catch((error: unknown) => setStatus(message(error)));
            }}
            onRestore={(tombstone) => {
              api
                .restore(dossier.investigation.id, tombstone.targetId)
                .then((next) => {
                  const held = acceptDossier(next);
                  // A claim or name read from a source that is itself tombstoned stays out of view until the source is restored.
                  const back =
                    next.artifacts.some((item) => item.id === tombstone.targetId) ||
                    next.claims.some((item) => item.id === tombstone.targetId) ||
                    next.entities.some((item) => item.id === tombstone.targetId);
                  setStatus(
                    `${
                      back
                        ? `Restored the ${tombstone.targetKind} “${clip(tombstone.label, 70)}”. The tombstone and the restore both stay in the log.`
                        : `The tombstone on “${clip(tombstone.label, 70)}” is lifted, but its source is still tombstoned; restore the source to bring it back into view.`
                    }${held}`,
                  );
                })
                .catch((error: unknown) => setStatus(message(error)));
            }}
          />
        )}
      </main>

      <footer>
        <span>{status}</span>
        <span>
          {dossier
            ? `${dossier.operations.length}/${dossier.investigation.toolCallLimit} tool calls · ${dossier.eventCount} events · append-only`
            : "append-only ledger"}
        </span>
      </footer>
    </div>
  );
}

/**
 * The campaign launched from this workbench, above whichever view is open: what it is working on
 * and how far the ledger says it has got while it runs, then what it measured.
 */
function RunPanel({
  run,
  here,
  onOpenSubject,
  onOpenInvestigation,
  onAgents,
  onDismiss,
}: {
  run: Run;
  /** False when the person has moved to another investigation since launching. */
  here: boolean;
  onOpenSubject: () => void;
  onOpenInvestigation: () => void;
  onAgents: () => void;
  onDismiss: () => void;
}) {
  const running = run.state === "running";
  const [now, setNow] = useState(() => Date.now());
  const [live, setLive] = useState<ActiveCampaign | null>(null);
  useEffect(() => {
    if (!running) {
      setLive(null);
      return;
    }
    let cancelled = false;
    const poll = () => {
      setNow(Date.now());
      api
        .activeCampaigns(run.investigationId)
        .then((items) => {
          if (cancelled) return;
          setLive(items.find((item) => item.kind === run.kind && (run.subjectId === null || item.subjectId === run.subjectId)) ?? null);
        })
        .catch(() => undefined);
    };
    poll();
    const timer = setInterval(poll, 1500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [running, run.investigationId, run.kind, run.subjectId, run.startedAt]);
  const state = running ? (live?.stopping ? "stopping" : live?.paused ? "paused" : "running") : run.state === "failed" ? "failed" : "finished";
  return (
    <section className={`run ${run.state}`} aria-live="polite" aria-label="Campaign launched from this workbench">
      <div className="run-head">
        <span className={`badge ${running ? (live?.paused ? "hypothetical" : "auto") : run.state === "failed" ? "contested" : "independently_corroborated"}`}>{state}</span>
        <span className="kind">{RUN_NAMES[run.kind]}</span>
        <span className="run-label" title={run.label}>
          {clip(run.label, 110)}
        </span>
        {!here && <span className="muted small">in “{clip(run.investigationTitle, 40)}”</span>}
        {running && (
          <span className="muted small">
            {Math.max(0, Math.round((now - run.startedAt) / 1000))}s · {live ? `${live.steps} step${live.steps === 1 ? "" : "s"} on the ledger` : "starting"}
          </span>
        )}
        <span className="run-actions">
          {running && live && !live.stopping && (
            <button
              type="button"
              title="Lanes finish the call in flight, then wait before their next model call."
              onClick={() => {
                api
                  .pauseCampaign(live.id, live.paused ? "resume" : "pause")
                  .then(setLive)
                  .catch(() => undefined);
              }}
            >
              {live.paused ? "Resume" : "Pause"}
            </button>
          )}
          {running && live && !live.stopping && (
            <button
              type="button"
              onClick={() => {
                api
                  .stopCampaign(live.id)
                  .then(setLive)
                  .catch(() => undefined);
              }}
            >
              Terminate
            </button>
          )}
          {!here && (
            <button type="button" className="link" onClick={onOpenInvestigation}>
              Go to that investigation
            </button>
          )}
          {here && !running && run.subjectId && (
            <button type="button" className="link" onClick={onOpenSubject}>
              Open the subject
            </button>
          )}
          {here && !running && (
            <button type="button" className="link" onClick={onAgents}>
              Full record in Agents
            </button>
          )}
          {!running && (
            <button type="button" className="link" onClick={onDismiss}>
              Dismiss
            </button>
          )}
        </span>
      </div>
      {!running && <p className={run.state === "failed" ? "run-summary warn" : "run-summary"}>{run.summary}</p>}
      {run.facts.length > 0 && (
        <ul className="run-facts">
          {run.facts.map((fact, index) => (
            <li key={`${index}-${fact.slice(0, 24)}`}>{fact}</li>
          ))}
        </ul>
      )}
      {run.traces.length > 0 && (
        <ol className="run-traces">
          {run.traces.map((trace) => (
            <li key={trace.taskId}>
              <span className="kind">{trace.role}</span>
              <em>{trace.status}</em>
              <span className="muted small">
                {trace.model} · {trace.toolCalls ?? 0} tool call{trace.toolCalls === 1 ? "" : "s"}
              </span>
              <span>
                {trace.error
                  ? trace.error
                  : trace.findings.map((finding) => `${finding.kind}: ${finding.text}`).join(" | ") || trace.uncertainty || "No findings."}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function DossierView({
  dossier,
  onSelect,
  onExport,
  onMerge,
  onSplit,
  onRestore,
}: {
  dossier: Dossier;
  onSelect: (selection: Selection) => void;
  onExport: () => void;
  onMerge: (entityIds: string[], label: string) => void;
  onSplit: (mergeId: string) => void;
  onRestore: (tombstone: Dossier["tombstones"][number]) => void;
}) {
  return (
    <article className="dossier">
      <header>
        <p className="kicker">Dossier</p>
        <h1>{dossier.investigation.title}</h1>
        <button type="button" onClick={onExport}>
          Export archive
        </button>
        <p className="muted">{dossier.citation.statement}</p>
      </header>
      <section>
        <h2>Open questions</h2>
        {dossier.openQuestions.length === 0 && <p className="muted">Nothing unresolved in the current view.</p>}
        <ul>
          {dossier.openQuestions.map((question) => (
            <li key={question.id}>
              <button
                type="button"
                onClick={() =>
                  onSelect({
                    kind: question.kind === "identity" ? "entity" : question.kind === "missing_source" ? "artifact" : "claim",
                    id: question.subjectId,
                  })
                }
              >
                <span className={`badge ${question.kind}`}>{question.kind.replace("_", " ")}</span>
                <span>{question.text}</span>
              </button>
              <p className="muted small">Would resolve it: {question.resolution}</p>
            </li>
          ))}
        </ul>
      </section>
      {dossier.echoes.length > 0 && (
        <section id="echoes">
          <h2>Echoes across investigations</h2>
          <p className="muted small">Shared bytes, names, or propositions held elsewhere in the ledger. Leads, not merged findings.</p>
          <ul>
            {dossier.echoes.map((echo) => (
              <li key={`${echo.kind}-${echo.subjectId}-${echo.otherId}`}>
                <button type="button" onClick={() => onSelect({ kind: echo.kind, id: echo.subjectId })}>
                  <span className={`badge ${echo.disagreement ? "contested" : "echo"}`}>{echo.kind}</span>
                  <span>{echo.label}</span>
                </button>
                <p className="muted small">
                  Also in {echo.otherInvestigationTitle}
                  {echo.disagreement
                    ? ` — ${echo.disagreement.here.replace(/_/g, " ")} here, ${echo.disagreement.there.replace(/_/g, " ")} there.`
                    : "."}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h2>Fragments</h2>
        {dossier.artifacts.length === 0 && <p className="muted">Nothing filed.</p>}
        <ul>
          {dossier.artifacts.map((artifact) => (
            <li key={artifact.id}>
              <button type="button" onClick={() => onSelect({ kind: "artifact", id: artifact.id })}>
                <strong>{artifact.title}</strong>
                <span>
                  {artifact.validFrom ?? "valid time unknown"} · {artifact.byteLength} bytes · {artifact.sha256.slice(0, 12)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2>Claims</h2>
        <ul className="claims">
          {dossier.claims.map((claim) => (
            <li key={claim.id}>
              <button type="button" onClick={() => onSelect({ kind: "claim", id: claim.id })}>
                <Badge epistemic={claim.epistemic} />
                <span>{claim.text}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      {dossier.identityCandidates.length > 0 && (
        <section>
          <h2>Unmerged identities</h2>
          <ul>
            {dossier.identityCandidates.map((candidate) => (
              <li key={candidate.label}>
                <strong>{candidate.label}</strong>
                <span>
                  {candidate.entityIds.length} entities across {candidate.artifactIds.length} fragments. Not merged.
                </span>
                <button type="button" onClick={() => onMerge(candidate.entityIds, candidate.label)}>
                  Record merge
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {dossier.identityMerges.length > 0 && (
        <section>
          <h2>Recorded merges</h2>
          <ul>
            {dossier.identityMerges.map((merge) => (
              <li key={merge.id}>
                <strong>{merge.label}</strong>
                <span>{merge.entityIds.length} entities. The merge is an event, not a deletion.</span>
                <button type="button" onClick={() => onSplit(merge.id)}>
                  Split
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {dossier.tombstones.length > 0 && (
        <section id="tombstones">
          <h2>Tombstoned records</h2>
          <p className="muted small">
            Out of view, still in the log. Restoring is another event: the record returns with everything that was read from it.
          </p>
          <ul className="tombstones">
            {dossier.tombstones.map((tombstone) => (
              <li key={tombstone.targetId}>
                <span className="badge hypothetical">{tombstone.targetKind}</span>
                <span className="tombstone-label">{clip(tombstone.label, 140)}</span>
                <span className="muted small">
                  tombstoned {tombstone.recordedAt.slice(0, 16).replace("T", " ")}
                  {tombstone.hides.claims + tombstone.hides.entities > 0
                    ? ` · also hides ${tombstone.hides.claims} claim${tombstone.hides.claims === 1 ? "" : "s"} and ${tombstone.hides.entities} name${tombstone.hides.entities === 1 ? "" : "s"} read from it`
                    : ""}
                </span>
                <button type="button" onClick={() => onRestore(tombstone)}>
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h2>Operations</h2>
        <ol className="ops">
          {dossier.operations.map((operation) => (
            <li key={operation.id}>
              <span>{operation.recordedAt.slice(0, 19).replace("T", " ")}</span>
              <strong>{operation.kind}</strong>
              <em>{operation.status}</em>
              <span>{operation.summary}</span>
            </li>
          ))}
        </ol>
      </section>
    </article>
  );
}

function Inspector({
  dossier,
  selection,
  busy,
  onSelect,
  onContradict,
  onTombstone,
  onInvestigate,
  onTribunal,
  onWatch,
}: {
  dossier: Dossier;
  selection: Selection | null;
  /** A campaign launched from this workbench is running; launch controls wait for it. */
  busy: boolean;
  onSelect: (selection: Selection) => void;
  onContradict: (claimId: string, otherClaimId: string) => void;
  onTombstone: (targetId: string, targetKind: "artifact" | "claim" | "entity") => void;
  onInvestigate: (subjectId: string) => void;
  onTribunal: (claimId: string) => void;
  onWatch: (subjectId: string) => void;
}) {
  const selectedClaim = selection?.kind === "claim" ? dossier.claims.find((claim) => claim.id === selection.id) : undefined;
  const artifactId =
    selection?.kind === "artifact"
      ? selection.id
      : selection?.kind === "claim"
        ? selectedClaim?.artifactId
        : selection?.kind === "entity"
          ? dossier.entities.find((entity) => entity.id === selection.id)?.artifactId
          : dossier.artifacts[0]?.id;
  const artifact = dossier.artifacts.find((item) => item.id === artifactId);
  const visibleClaims =
    selection?.kind === "entity"
      ? dossier.claims.filter((claim) => claim.entityIds.includes(selection.id))
      : artifact
        ? dossier.claims.filter((claim) => claim.artifactId === artifact.id)
        : dossier.claims;
  const [otherId, setOtherId] = useState("");
  // The claim chosen as the other side belongs to the claim that was selected when it was chosen.
  useEffect(() => setOtherId(""), [selectedClaim?.id]);

  return (
    <section className="inspector">
      <div className="claim-column">
        <h2>{artifact?.title ?? "Claims"}</h2>
        <ul>
          {visibleClaims.map((claim) => (
            <li key={claim.id}>
              <button
                type="button"
                className={selectedClaim?.id === claim.id ? "selected" : ""}
                onClick={() => onSelect({ kind: "claim", id: claim.id })}
              >
                <Badge epistemic={claim.epistemic} />
                <span>{claim.text}</span>
                {claim.locator ? <span className="locator">{claim.locator}</span> : null}
              </button>
            </li>
          ))}
        </ul>
        {selection && (
          <div className="drop-actions">
            <button type="button" disabled={busy} title={busy ? RUNNING_NOTE : undefined} onClick={() => onInvestigate(selection.id)}>
              Investigate
            </button>
            {selection.kind === "claim" && (
              <button type="button" disabled={busy} title={busy ? RUNNING_NOTE : undefined} onClick={() => onTribunal(selection.id)}>
                Convene tribunal
              </button>
            )}
            <button type="button" onClick={() => onTombstone(selection.id, selection.kind)}>
              Tombstone
            </button>
            <button type="button" onClick={() => onWatch(selection.id)}>
              Watch (Frontier)
            </button>
          </div>
        )}
        {selectedClaim && (
          <form
            key={selectedClaim.id}
            className="contradict"
            onSubmit={(event) => {
              event.preventDefault();
              if (otherId) onContradict(selectedClaim.id, otherId);
            }}
          >
            <p>{selectedClaim.epistemic.basis}</p>
            <p className="rule">
              {selectedClaim.epistemic.rule}
              {selectedClaim.locator && artifact ? ` · ${artifact.filename ?? artifact.title}:${selectedClaim.locator}` : ""}
            </p>
            <label>
              Contradicts
              <select value={otherId} onChange={(event) => setOtherId(event.target.value)}>
                <option value="">Choose a claim</option>
                {dossier.claims
                  .filter((claim) => claim.id !== selectedClaim.id)
                  .map((claim) => (
                    <option key={claim.id} value={claim.id}>
                      {claim.text.slice(0, 80)}
                    </option>
                  ))}
              </select>
            </label>
            <button type="submit" disabled={!otherId}>
              Record contradiction
            </button>
          </form>
        )}
      </div>
      <div className="source-column">
        {artifact ? (
          <>
            <header>
              <h2>{artifact.title}</h2>
              <p>
                {artifact.mediaType} · sha256 {artifact.sha256.slice(0, 16)} · {artifact.validFrom ?? "no valid time"}
              </p>
              {artifact.sourceUrl ? (
                <p className="muted small">
                  Acquired from <a href={artifact.sourceUrl} target="_blank" rel="noreferrer">{artifact.sourceUrl}</a>
                  {artifact.acquiredBy ? ` by ${artifact.acquiredBy}` : ""} · {artifact.recordedAt}
                </p>
              ) : null}
            </header>
            <IntakePanel investigationId={dossier.investigation.id} artifactId={artifact.id} eventCount={dossier.eventCount} onSelect={onSelect} />
            {artifact.mediaType.startsWith("image/") && (
              <img src={`/api/artifacts/${artifact.id}/content`} alt={artifact.title} />
            )}
            {artifact.text ? (
              <SourceText text={artifact.text} claim={selectedClaim} />
            ) : (
              <p className="muted">No text extracted. The bytes are preserved.</p>
            )}
          </>
        ) : (
          <p className="muted">Select a fragment.</p>
        )}
      </div>
    </section>
  );
}

function IntakePanel({
  investigationId,
  artifactId,
  eventCount,
  onSelect,
}: {
  investigationId: string;
  artifactId: string;
  eventCount: number;
  onSelect: (selection: Selection) => void;
}) {
  const [report, setReport] = useState<IntakeReport | null>(null);
  const [open, setOpen] = useState(true);
  useEffect(() => {
    let live = true;
    api
      .intake(investigationId, artifactId)
      .then((next) => {
        if (live) setReport(next);
      })
      .catch(() => {
        if (live) setReport(null);
      });
    return () => {
      live = false;
    };
  }, [investigationId, artifactId, eventCount]);
  if (!report) return null;
  const { submitted, known, unfamiliar, opportunities, quality } = report;
  return (
    <section className="intake">
      <button type="button" className="intake-toggle" onClick={() => setOpen((current) => !current)}>
        <span className="kicker">Intake</span>
        <span className="muted">
          {submitted.claims} claims · {submitted.entities} names · {submitted.anchored} anchored ({submitted.anchoring}) ·{" "}
          {known.repeatedEntities.length} known · {unfamiliar.newEntities.length} new · {opportunities.length} leads
        </span>
        <span className="muted">{open ? "−" : "+"}</span>
      </button>
      {open && (
        <div className="intake-grid">
          <div>
            <h3>Quality</h3>
            <ul>
              {quality.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
          <div>
            <h3>Already known</h3>
            {known.repeatedEntities.length === 0 && known.echoes.length === 0 && known.cites.length === 0 && <p className="muted">Nothing here was on the ledger before.</p>}
            <ul>
              {known.repeatedEntities.map((item) => (
                <li key={item.name}>
                  {item.name} <span className="muted">in {item.artifactIds.length} other fragment{item.artifactIds.length === 1 ? "" : "s"}</span>
                </li>
              ))}
              {known.cites.map((item) => (
                <li key={item.artifactId}>
                  cites{" "}
                  <button type="button" className="link" onClick={() => onSelect({ kind: "artifact", id: item.artifactId })}>
                    {item.title}
                  </button>
                </li>
              ))}
              {known.echoes.slice(0, 8).map((echo) => (
                <li key={`${echo.kind}-${echo.label}-${echo.otherInvestigationId}`}>
                  <span className="badge">echo</span> {clip(echo.label, 50)} <span className="muted">also in {echo.otherInvestigationTitle}</span>
                  {echo.disagreement && (
                    <span className="badge contested">
                      {echo.disagreement.here} here, {echo.disagreement.there} there
                    </span>
                  )}
                </li>
              ))}
              {known.echoes.length > 8 && (
                <li className="muted">+{known.echoes.length - 8} more echoes; see the dossier.</li>
              )}
            </ul>
          </div>
          <div>
            <h3>Unfamiliar</h3>
            {unfamiliar.newEntities.length === 0 && <p className="muted">No new names.</p>}
            <ul>
              {unfamiliar.newEntities.map((item) => (
                <li key={item.id}>
                  <button type="button" className="link" onClick={() => onSelect({ kind: "entity", id: item.id })}>
                    {item.name}
                  </button>{" "}
                  <span className="muted">{item.kind}</span>
                </li>
              ))}
            </ul>
            {unfamiliar.unsupportedClaims > 0 && (
              <p className="muted">{unfamiliar.unsupportedClaims} claims rest on this fragment alone.</p>
            )}
          </div>
          <div>
            <h3>Entry points</h3>
            {opportunities.length === 0 && <p className="muted">No open question touches this fragment yet.</p>}
            <ul>
              {opportunities.map((question) => (
                <li key={question.id}>
                  <span className="badge hypothetical">{question.kind.replace("_", " ")}</span> {clip(question.text, 110)}
                  <span className="muted"> — {question.resolution}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}

function SourceText({ text, claim }: { text: string; claim: Claim | undefined }) {
  if (!claim || claim.end <= claim.start || claim.end > text.length) return <p className="source">{text}</p>;
  return (
    <p className="source">
      {text.slice(0, claim.start)}
      <mark>{text.slice(claim.start, claim.end)}</mark>
      {text.slice(claim.end)}
    </p>
  );
}

function GraphView({
  dossier,
  asOf,
  since: initialSince,
  selection,
  onSelect,
  onOpen,
}: {
  dossier: Dossier;
  asOf: AsOf;
  since: string | null;
  selection: Selection | null;
  /** Marks a node as selected and stays in the graph, so a second click can draw a path. */
  onSelect: (selection: Selection) => void;
  /** Leaves the graph for the Inspector on that record. */
  onOpen: (selection: Selection) => void;
}) {
  const [kinds, setKinds] = useState({ artifact: true, claim: true, entity: true });
  const [pathAnchor, setPathAnchor] = useState<string | null>(null);
  const [pathNodes, setPathNodes] = useState<string[] | null>(null);
  const [since, setSince] = useState(initialSince ? toLocalInput(initialSince) : "");
  const [diff, setDiff] = useState<GraphDiff | null>(null);
  const [diffNote, setDiffNote] = useState("");
  const analytics = dossier.graph.analytics;
  const nodes = dossier.graph.nodes.filter((node) => kinds[node.kind]);
  const visible = new Set(nodes.map((node) => node.id));
  const layout = useMemo(() => place(nodes, analytics.components), [nodes, analytics.components]);
  const pathEdgeIds = useMemo(() => (pathNodes ? edgesOnPath(dossier, pathNodes) : new Set<string>()), [dossier, pathNodes]);
  const hubIds = new Set(analytics.hubs.map((hub) => hub.id));
  const bridgeIds = new Set(analytics.bridges);
  const isolatedIds = new Set(analytics.isolated);
  const addedIds = new Set(diff?.addedNodes.map((node) => node.id) ?? []);
  const relabeledIds = new Set(diff?.relabeled.map((item) => item.claimId) ?? []);
  const addedEdgeIds = new Set(diff?.addedEdges.map((edge) => edge.id) ?? []);

  useEffect(() => {
    if (initialSince) {
      setSince(toLocalInput(initialSince));
      loadDiff(initialSince);
      return;
    }
    setDiff(null);
    setDiffNote("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dossier.investigation.id, initialSince, dossier.eventCount]);

  function loadDiff(from: string) {
    if (!from) {
      setDiff(null);
      setDiffNote("");
      return;
    }
    api
      .graphDiff(dossier.investigation.id, from, asOf)
      .then((result) => {
        setDiff(result);
        setDiffNote(
          `${result.addedNodes.length} added, ${result.removedNodes.length} removed, ${result.addedEdges.length} new links, ${result.relabeled.length} relabeled since ${new Date(result.from).toLocaleString()}.`,
        );
      })
      .catch((error: Error) => setDiffNote(error.message));
  }

  const selectedNode = selection ? dossier.graph.nodes.find((node) => node.id === selection.id) : undefined;
  const anchorNode = pathAnchor ? dossier.graph.nodes.find((node) => node.id === pathAnchor) : undefined;

  return (
    <div className="graph-scroll">
      <p className="muted">
        Click a node to select it, then another to highlight a shortest path between them. Click the first node again to clear. Double-click a
        node to open it in the Inspector.
      </p>
      <div className="graph-filters graph-selection" aria-live="polite">
        {selectedNode ? (
          <>
            <span>
              Selected {selectedNode.kind}: <strong>{clip(selectedNode.label, 70)}</strong>
            </span>
            <button type="button" className="link" onClick={() => onOpen({ kind: selectedNode.kind, id: selectedNode.id })}>
              Open in Inspector
            </button>
            <span className="graph-stat">
              {pathNodes && anchorNode
                ? pathNodes.length > 0
                  ? `Path from ${clip(anchorNode.label, 30)}: ${pathNodes.length - 1} link${pathNodes.length === 2 ? "" : "s"}.`
                  : `No path from ${clip(anchorNode.label, 30)} to this node.`
                : anchorNode
                  ? "Click another node for the shortest path."
                  : ""}
            </span>
          </>
        ) : (
          <span>Nothing selected.</span>
        )}
      </div>
      <div className="graph-filters">
        {(["artifact", "claim", "entity"] as const).map((kind) => (
          <label key={kind}>
            <input
              type="checkbox"
              checked={kinds[kind]}
              onChange={(event) => setKinds((current) => ({ ...current, [kind]: event.target.checked }))}
            />
            {kind}
          </label>
        ))}
        <span className="graph-stat">
          {analytics.components.length} cluster{analytics.components.length === 1 ? "" : "s"} · {analytics.hubs.length} hub
          {analytics.hubs.length === 1 ? "" : "s"} · {analytics.bridges.length} bridge{analytics.bridges.length === 1 ? "" : "s"} ·{" "}
          {analytics.isolated.length} isolated
        </span>
      </div>
      <div className="graph-filters graph-diff">
        <label>
          since
          <input
            type="datetime-local"
            value={since}
            onChange={(event) => {
              setSince(event.target.value);
              loadDiff(event.target.value);
            }}
          />
        </label>
        {diffNote ? <span className="graph-stat">{diffNote}</span> : <span className="graph-stat">Pick a moment to see what changed after it.</span>}
      </div>
      {diff && diff.relabeled.length > 0 ? (
        <ul className="graph-relabeled">
          {diff.relabeled.map((item) => (
            <li key={item.claimId}>
              <button type="button" className="link" onClick={() => onOpen({ kind: "claim", id: item.claimId })}>
                {clip(item.text, 90)}
              </button>{" "}
              <span className="muted">
                {item.before} → {item.after}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <svg width={layout.width} height={layout.height} role="img" aria-label="Evidence graph">
        {dossier.graph.edges.map((edge) => {
          if (!visible.has(edge.from) || !visible.has(edge.to)) return null;
          const from = layout.positions.get(edge.from);
          const to = layout.positions.get(edge.to);
          if (!from || !to) return null;
          const active = selection && (selection.id === edge.from || selection.id === edge.to);
          const onPath = pathEdgeIds.has(edge.id);
          const added = addedEdgeIds.has(edge.id);
          return (
            <path
              key={edge.id}
              d={edgePath(from, to)}
              className={`edge ${edge.kind === "contradicts" ? "contradicts" : edge.kind === "same_as" ? "same_as" : onPath ? "path" : active ? "active" : added ? "added" : ""}`}
            />
          );
        })}
        {nodes.map((node) => {
          const box = layout.positions.get(node.id);
          if (!box) return null;
          const active = selection?.id === node.id;
          const marks = [
            hubIds.has(node.id) ? "hub" : null,
            bridgeIds.has(node.id) ? "bridge" : null,
            isolatedIds.has(node.id) ? "isolated" : null,
            addedIds.has(node.id) ? "added" : null,
            relabeledIds.has(node.id) ? "relabeled" : null,
          ].filter((mark): mark is string => Boolean(mark));
          return (
            <g
              key={node.id}
              transform={`translate(${box.x} ${box.y})`}
              onClick={() => {
                if (!pathAnchor) {
                  setPathAnchor(node.id);
                  setPathNodes(null);
                  onSelect({ kind: node.kind, id: node.id });
                  return;
                }
                if (pathAnchor === node.id) {
                  setPathAnchor(null);
                  setPathNodes(null);
                  return;
                }
                // An empty path means one was looked for and the two nodes are not connected.
                setPathNodes(shortestPath(dossier, pathAnchor, node.id) ?? []);
                onSelect({ kind: node.kind, id: node.id });
              }}
              onDoubleClick={() => onOpen({ kind: node.kind, id: node.id })}
            >
              <rect width={box.w} height={box.h} rx="2" className={`node ${node.kind}${active ? " active" : ""} ${marks.join(" ")}`} />
              <text x="12" y="22" className="node-kind">
                {node.kind}
                {marks.length > 0 ? ` · ${marks.join(" · ")}` : ""}
                {analytics.degree[node.id] ? ` · ${analytics.degree[node.id]}` : ""}
              </text>
              <text x="12" y="42" className="node-label">
                {clip(node.label, 32)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function SearchView({
  investigationId,
  asOf,
  initialQuery,
  initialStatus,
  onSelect,
}: {
  investigationId: string;
  asOf: AsOf;
  initialQuery: string;
  initialStatus: string;
  onSelect: (selection: Selection) => void;
}) {
  const [q, setQ] = useState(initialQuery);
  const [statusFilter, setStatusFilter] = useState(initialStatus);
  const [hits, setHits] = useState<DiscoveryHit[]>([]);
  const [discovery, setDiscovery] = useState<DiscoveryResult | null>(null);
  const [globalHits, setGlobalHits] = useState<GlobalSearchHit[]>([]);
  const [global, setGlobal] = useState(false);
  const [semantic, setSemantic] = useState(false);
  const [note, setNote] = useState("Search claims, names, and fragment text. Constrain with: before 1980 · after 1950 · with \"Name\" · relationships between A and B · near 40.71,-74.00 within 50km · secondary.");

  useEffect(() => {
    setQ(initialQuery);
    setStatusFilter(initialStatus);
    if (!initialQuery && !initialStatus) return;
    runSearch(initialQuery, initialStatus, false, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuery, initialStatus, investigationId, asOf]);

  function runSearch(q: string, statusFilter: string, useGlobal: boolean, useSemantic: boolean) {
    const filter = {
      ...(statusFilter ? { status: statusFilter, kind: "claim" as const } : {}),
      ...(useSemantic ? { semantic: true } : {}),
    };
    if (useGlobal) {
      api
        .searchAll(q, asOf, filter)
        .then((next) => {
          setGlobalHits(next);
          setHits([]);
          setNote(next.length ? `${next.length} cross-investigation hits` : "No hits.");
        })
        .catch((error: unknown) => setNote(message(error)));
      return;
    }
    api
      .discover(investigationId, q, asOf, filter)
      .then((next) => {
        setHits(next.hits);
        setDiscovery(next);
        setGlobalHits([]);
        const excluded = Object.entries(next.excluded)
          .filter(([, count]) => count > 0)
          .map(([reason, count]) => `${count} ${excludedLabel(reason)}`);
        setNote(
          [
            next.hits.length ? `${next.hits.length} hits` : "No hits.",
            next.applied.length ? `Constrained to ${next.applied.join("; ")}.` : "",
            excluded.length ? `Excluded: ${excluded.join(", ")}.` : "",
            next.unknownEntities.length ? `Not held as an entity: ${next.unknownEntities.join(", ")}.` : "",
          ]
            .filter(Boolean)
            .join(" "),
        );
      })
      .catch((error: unknown) => setNote(message(error)));
  }

  return (
    <section className="search">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          runSearch(q, statusFilter, global, semantic);
        }}
      >
        <input aria-label="Search evidence" value={q} onChange={(event) => setQ(event.target.value)} placeholder="Search the ledger" />
        <label>
          <input type="checkbox" checked={semantic} onChange={(event) => setSemantic(event.target.checked)} />
          Semantic tokens
        </label>
        <label>
          <input type="checkbox" checked={global} onChange={(event) => setGlobal(event.target.checked)} />
          All investigations (ECHO)
        </label>
        <button type="submit">Search</button>
      </form>
      <p className="muted">{note}</p>
      <ul>
        {globalHits.map((hit) => (
          <li key={`${hit.investigationId}-${hit.kind}-${hit.id}`}>
            <button type="button" onClick={() => onSelect({ kind: hit.kind, id: hit.id })}>
              <span className="kind">{hit.investigationTitle}</span>
              <strong>{hit.label}</strong>
              <span>{hit.snippet}</span>
              <MatchGrade hit={hit} />
            </button>
          </li>
        ))}
        {hits.map((hit) => (
          <li key={`${hit.kind}-${hit.id}`}>
            <button
              type="button"
              onClick={() => onSelect({ kind: hit.kind, id: hit.id })}
            >
              <span className="kind">{hit.kind}</span>
              <strong>{hit.label}</strong>
              <span>{hit.snippet}</span>
              <MatchGrade hit={hit} />
              {hit.dates && hit.dates.length > 0 && (
                <span className="muted small" title="Dates read from the text and the artifact's valid time; the constraint was judged on these">
                  dated {hit.dates.join(", ")}
                </span>
              )}
              {hit.distanceKm !== null && (
                <span className="muted small" title="Great-circle distance from the nearest coordinates in the text to the query centre">
                  {hit.distanceKm} km away
                </span>
              )}
              {hit.via.length > 0 && <span className="muted small">via {hit.via.join(" + ")}</span>}
            </button>
          </li>
        ))}
      </ul>
      {discovery && discovery.query.near && hits.length === 0 && <p className="muted">Nothing with coordinates lies within that radius. Coordinates are read from the text, never inferred from place names.</p>}
    </section>
  );
}

function excludedLabel(reason: string): string {
  switch (reason) {
    case "undated":
      return "undated (could not be judged against the time window)";
    case "outsideWindow":
      return "dated outside the window";
    case "unlocated":
      return "without coordinates";
    case "outsideRadius":
      return "outside the radius";
    case "offEntity":
      return "not carrying every named entity";
    default:
      return reason;
  }
}

function MatchGrade({ hit }: { hit: SearchHit }) {
  if (!hit.score) return null;
  const why =
    hit.match === "exact"
      ? "phrase present"
      : hit.match === "lexical"
        ? `all terms: ${hit.matched.join(", ")}`
        : hit.matched.length
          ? `resemblance only: ${hit.matched.join(", ")}`
          : "resemblance only";
  return (
    <span className={`match ${hit.match}`} title={why}>
      {hit.match} · {hit.score.toFixed(1)}
    </span>
  );
}

function Badge({ epistemic }: { epistemic: Claim["epistemic"] }) {
  return <span className={`badge ${epistemic.status}`}>{epistemic.status.replaceAll("_", " ")}</span>;
}

function place(nodes: Dossier["graph"]["nodes"], components: { id: string; nodeIds: string[] }[]) {
  const columns = { artifact: 24, claim: 340, entity: 680 };
  // Cluster rows by connected component so related material sits together; larger components first.
  const componentOf = new Map<string, number>();
  components.forEach((component, index) => {
    for (const nodeId of component.nodeIds) componentOf.set(nodeId, index);
  });
  const ordered = [...nodes].sort((a, b) => (componentOf.get(a.id) ?? Infinity) - (componentOf.get(b.id) ?? Infinity));
  const grouped = {
    artifact: ordered.filter((node) => node.kind === "artifact"),
    claim: ordered.filter((node) => node.kind === "claim"),
    entity: ordered.filter((node) => node.kind === "entity"),
  };
  const positions = new Map<string, { x: number; y: number; w: number; h: number }>();
  let height = 120;
  for (const kind of ["artifact", "claim", "entity"] as const) {
    let y = 28;
    let previous: number | undefined;
    for (const node of grouped[kind]) {
      const component = componentOf.get(node.id) ?? -1;
      if (previous !== undefined && component !== previous) y += 28;
      previous = component;
      positions.set(node.id, { x: columns[kind], y, w: 270, h: 64 });
      height = Math.max(height, y + 100);
      y += 84;
    }
  }
  return { positions, width: 990, height };
}

function edgePath(
  from: { x: number; y: number; w: number; h: number },
  to: { x: number; y: number; w: number; h: number },
): string {
  const y1 = from.y + from.h / 2;
  const y2 = to.y + to.h / 2;
  if (Math.abs(from.x - to.x) < 8) {
    const x = from.x + from.w;
    return `M ${x} ${y1} C ${x + 48} ${y1}, ${x + 48} ${y2}, ${to.x + to.w} ${y2}`;
  }
  const x1 = from.x + from.w;
  const x2 = to.x;
  const mid = (x1 + x2) / 2;
  return `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
}

function burrowSummary(result: BurrowResult): string {
  const branches = result.branches.map((branch) => `${branch.role}:${branch.status}${branch.criterion === "unknown" ? "" : `/${branch.criterion}`}`).join(", ");
  const converged = result.convergences.length
    ? ` Branches converged on ${result.convergences.map((item) => `"${item.label}"`).join(", ")}.`
    : "";
  const o = result.outcome;
  const delta = [
    o.hypotheses ? `${o.hypotheses} hypotheses` : "",
    o.artifacts ? `${o.artifacts} artifacts` : "",
    o.claims ? `${o.claims} claims` : "",
    o.openQuestions ? `${o.openQuestions} open questions` : "",
    o.contradictions ? `${o.contradictions} contradictions` : "",
  ].filter(Boolean);
  const measured = delta.length ? ` Ledger: +${delta.join(", +")}.` : " Ledger unchanged.";
  const triggered = result.triggered.length ? ` ${result.triggered.length} follow-up${result.triggered.length === 1 ? "" : "s"} proposed.` : "";
  return `${result.terminated ? "Burrow terminated." : "Burrow finished."} ${branches || "no branches"}.${converged}${measured}${triggered}${result.recorded === false ? NOT_RECORDED : ""}`;
}

/** The run finished, but the ledger cap was reached before its campaign record could be written. */
const NOT_RECORDED = " The ledger cap was reached, so this run is not in the Campaigns list. Raise the cap before the next one.";

/** Why a launch control is disabled. */
const RUNNING_NOTE = "A campaign started from this workbench is still running. One runs at a time.";

/** The measured lines of a burrow, for the run panel: one per branch, then what converged and what it opened. */
function burrowFacts(result: BurrowResult): string[] {
  return [
    ...result.branches.map(
      (branch) =>
        `${branch.role} branch ${branch.status}${branch.skipReason ? ` (${branch.skipReason})` : ""}: ${branch.retrieved} grounded, ${branch.inferred} inferred, ${branch.unverified} unverified in ${branch.turns} turn${branch.turns === 1 ? "" : "s"} and ${branch.toolCalls} tool call${branch.toolCalls === 1 ? "" : "s"}${
          branch.done ? `; completion criterion ${branch.criterion}` : ""
        }. ${clip(branch.objective, 140)}`,
    ),
    ...result.convergences.map((item) => `Branches converged on “${item.label}”. Check whether they share a source before treating it as corroboration.`),
    ...result.triggered.map((question) => `Opened a question: ${clip(question.text, 160)}`),
  ];
}

function tribunalFacts(result: TribunalResult): string[] {
  const models = [...new Set(result.traces.filter((trace) => trace.role !== "adjudicator").map((trace) => trace.model))];
  const textOf = (claimId: string) => clip(result.dossier.claims.find((claim) => claim.id === claimId)?.text ?? claimId, 90);
  return [
    result.independence === "models"
      ? `Panel independence by models: the three briefs came from ${models.length} different models (${models.join(", ")}).`
      : `Panel independence by context only: one model (${models.join(", ") || "unknown"}) wrote every brief, each without seeing the others.`,
    ...result.recordedContradictions.map((pair) => `Recorded on the ledger as in conflict: “${textOf(pair.claimId)}” and “${textOf(pair.otherClaimId)}”.`),
  ];
}

function frontierSummary(result: FrontierResult): string {
  const parts = [
    `${result.fetched.length} source${result.fetched.length === 1 ? "" : "s"} fetched`,
    `${result.changed.length} changed`,
    `${result.traces.length} agent run${result.traces.length === 1 ? "" : "s"}`,
    `${result.skipped.length} skipped`,
    `${result.pending.length} pending approval`,
  ];
  return `${result.terminated ? "Frontier pass terminated" : "Frontier pass"}: ${parts.join(", ")}.${result.briefingId ? " Briefing on the ledger." : ""}`;
}

function frontierFacts(result: FrontierResult): string[] {
  return [
    ...result.fetched.map((item) => `Fetched and preserved ${item.url}: ${item.claims} claim${item.claims === 1 ? "" : "s"} anchored.`),
    ...result.changed.map((item) => `${item.url} changed; the new snapshot is preserved beside the old one.`),
    ...result.skipped.map((item) => `Skipped ${item.subjectId.slice(0, 8)}: ${item.reason}.`),
    ...result.pending.map((item) => `Waiting for approval (${item.kind.replace(/_/g, " ")}): ${clip(item.label, 110)}. ${item.reason}.`),
  ];
}

function toLocalInput(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function MapView({
  dossier,
  onSelect,
}: {
  dossier: Dossier;
  onSelect: (kind: "artifact" | "claim", id: string) => void;
}) {
  const all = useMemo(() => buildMapPoints(dossier), [dossier]);
  const [fromYear, setFromYear] = useState("");
  const [toYear, setToYear] = useState("");
  const [includeUndated, setIncludeUndated] = useState(true);
  const [radiusKm, setRadiusKm] = useState(50);
  const [focus, setFocus] = useState<string | null>(null);
  const points = useMemo(
    () => filterByYears(all, fromYear ? Number(fromYear) : null, toYear ? Number(toYear) : null, includeUndated),
    [all, fromYear, toYear, includeUndated],
  );
  const analysis = useMemo(() => analyzeMap(points, radiusKm), [points, radiusKm]);
  const frame = useMemo(() => frameFor(points, 720, 360), [points]);
  const grid = useMemo(() => graticule(frame), [frame]);
  const projected = useMemo(() => points.map((point) => projectPoint(point, frame)), [points, frame]);
  const centroids = useMemo(
    () => analysis.clusters.filter((cluster) => cluster.members.length > 1).map((cluster) => ({ ...cluster, ...projectPoint(cluster.centroid, frame) })),
    [analysis, frame],
  );
  const focused = focus ? analysis.pairs.find((pair) => `${pair.a.id}|${pair.b.id}` === focus) ?? null : null;
  const undated = all.filter((point) => !point.when).length;
  return (
    <article className="dossier">
      <header>
        <p className="kicker">Geographic</p>
        <h1>{dossier.investigation.title}</h1>
        <p className="muted">
          Coordinates extracted from text; nothing here is verified ground truth. Distances are measured, clusters are proximity only.
          Proximity is never a relationship.
        </p>
      </header>
      {all.length === 0 ? (
        <p className="muted">No coordinates found in claims or artifacts yet. Decimal pairs (51.5074, -0.1278) and DMS notation are recognised.</p>
      ) : (
        <>
          <form className="map-controls" onSubmit={(event) => event.preventDefault()}>
            <label>
              From year
              <input value={fromYear} onChange={(event) => setFromYear(event.target.value.replace(/\D/g, "").slice(0, 4))} placeholder="any" inputMode="numeric" />
            </label>
            <label>
              To year
              <input value={toYear} onChange={(event) => setToYear(event.target.value.replace(/\D/g, "").slice(0, 4))} placeholder="any" inputMode="numeric" />
            </label>
            <label>
              <input type="checkbox" checked={includeUndated} onChange={(event) => setIncludeUndated(event.target.checked)} />
              Include undated ({undated})
            </label>
            <label>
              Cluster radius
              <select value={radiusKm} onChange={(event) => setRadiusKm(Number(event.target.value))}>
                {[1, 5, 25, 50, 100, 250, 500].map((km) => (
                  <option key={km} value={km}>
                    {km} km
                  </option>
                ))}
              </select>
            </label>
            <span className="muted">
              {points.length} of {all.length} points · {analysis.clusters.length} clusters
            </span>
          </form>
          <svg className="map-canvas" viewBox="0 0 720 360" role="img" aria-label="Coordinate plot">
            <rect width="720" height="360" fill="var(--panel)" />
            {grid.lons.map((lon) => {
              const { x } = projectPoint({ lat: frame.minLat, lon }, frame);
              return (
                <g key={`lon-${lon}`}>
                  <line x1={x} y1={frame.pad} x2={x} y2={360 - frame.pad} stroke="var(--line)" strokeDasharray="2 4" />
                  <text x={x} y={354} fontSize="9" textAnchor="middle" fill="var(--muted)">{lon}°</text>
                </g>
              );
            })}
            {grid.lats.map((lat) => {
              const { y } = projectPoint({ lat, lon: frame.minLon }, frame);
              return (
                <g key={`lat-${lat}`}>
                  <line x1={frame.pad} y1={y} x2={720 - frame.pad} y2={y} stroke="var(--line)" strokeDasharray="2 4" />
                  <text x={4} y={y + 3} fontSize="9" fill="var(--muted)">{lat}°</text>
                </g>
              );
            })}
            {centroids.map((cluster) => (
              <g key={cluster.id}>
                <circle cx={cluster.x} cy={cluster.y} r={10 + Math.min(24, cluster.members.length * 3)} fill="var(--amber)" fillOpacity="0.12" stroke="var(--amber)" strokeOpacity="0.5" />
                <text x={cluster.x} y={cluster.y - 14 - Math.min(24, cluster.members.length * 3)} fontSize="10" textAnchor="middle" fill="var(--amber)">
                  {cluster.members.length} · r {formatKm(cluster.radiusKm)}
                </text>
              </g>
            ))}
            {focused && (() => {
              const a = projectPoint(focused.a, frame);
              const b = projectPoint(focused.b, frame);
              return (
                <g>
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="var(--amber)" strokeWidth="1.5" />
                  <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 6} fontSize="10" textAnchor="middle" fill="var(--amber)">
                    {formatKm(focused.km)} measured
                  </text>
                </g>
              );
            })()}
            {projected.map((point) => (
              <g key={point.id} onClick={() => onSelect(point.sourceKind, point.sourceId)} style={{ cursor: "pointer" }}>
                <circle cx={point.x} cy={point.y} r={5} fill={point.whenUncertain ? "none" : "var(--amber)"} stroke="var(--amber)" strokeWidth="1.5" />
                <title>
                  {point.label} · {point.sourceLabel} · {point.when ?? "undated"}{point.whenUncertain ? " (time uncertain)" : ""}
                </title>
              </g>
            ))}
          </svg>
          <p className="muted">Filled: dated to a day or month. Hollow: year-only or undated. Click a point to open its source.</p>
          <section className="map-panels">
            <div>
              <h2>Measured distances</h2>
              {analysis.pairs.length === 0 && <p className="muted">Two or more points are needed to measure.</p>}
              <ul className="measure-list">
                {analysis.pairs.map((pair) => {
                  const key = `${pair.a.id}|${pair.b.id}`;
                  return (
                    <li key={key}>
                      <button type="button" className={focus === key ? "active" : ""} onClick={() => setFocus(focus === key ? null : key)}>
                        <strong>{formatKm(pair.km)}</strong> {pair.a.label} ↔ {pair.b.label}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
            <div>
              <h2>Clusters</h2>
              <ul className="measure-list">
                {analysis.clusters.map((cluster) => (
                  <li key={cluster.id}>
                    <strong>{cluster.members.length}</strong> within {formatKm(cluster.radiusKm)} of {cluster.centroid.lat.toFixed(3)}, {cluster.centroid.lon.toFixed(3)}
                    <ul>
                      {cluster.members.map((point) => (
                        <li key={point.id}>
                          <button type="button" onClick={() => onSelect(point.sourceKind, point.sourceId)}>
                            {point.label} — {clip(point.sourceLabel, 70)} <span className="muted">{point.when ?? "undated"}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        </>
      )}
    </article>
  );
}

function HypothesisLabView({
  dossier,
  busy,
  onSave,
  onExamine,
  onSelect,
}: {
  dossier: Dossier;
  busy: boolean;
  onSave: (hypothesisId: string, falsificationCriteria: string, supportClaimIds: string[]) => void;
  onExamine: (claimId: string) => void;
  onSelect: (selection: Selection) => void;
}) {
  const matrix = useMemo(() => hypothesisMatrix(dossier), [dossier]);
  return (
    <article className="dossier">
      <header>
        <p className="kicker">Hypothesis laboratory</p>
        <h1>{dossier.investigation.title}</h1>
        <p className="muted">
          Competing explanations stay separate from claims until evidence warrants promotion. Support is what the analyst attached; the
          ledger does not promote it.
        </p>
      </header>
      {dossier.hypotheses.length === 0 && <p className="muted">No hypotheses yet. Agents or inference findings will file them.</p>}
      {matrix.rows.length > 0 && (
        <section className="lab-matrix">
          <h2>Evidence matrix</h2>
          <table>
            <thead>
              <tr>
                <th>Hypothesis</th>
                <th>Support</th>
                <th>Contested support</th>
                <th>Falsifiable</th>
                <th>Shares claims with</th>
                <th>Adversarial</th>
              </tr>
            </thead>
            <tbody>
              {matrix.rows.map((row) => (
                <tr key={row.id}>
                  <td>{clip(row.text, 90)}</td>
                  <td>
                    {row.support.length === 0 ? <span className="muted">none</span> : row.support.map((claim) => (
                      <button key={claim.id} type="button" className="link" onClick={() => onSelect({ kind: "claim", id: claim.id })}>
                        {clip(claim.text, 40)}
                      </button>
                    ))}
                  </td>
                  <td>{row.contested.length ? <span className="badge contested">{row.contested.length}</span> : <span className="muted">0</span>}</td>
                  <td>{row.falsifiable ? "yes" : <span className="badge hypothetical">no criteria</span>}</td>
                  <td>{row.rivals.length ? row.rivals.map((rival) => clip(rival, 36)).join("; ") : <span className="muted">—</span>}</td>
                  <td>
                    {row.examined ? <span className="badge">tribunal held</span> : null}
                    {row.support[0] ? (
                      <button type="button" disabled={busy} title={busy ? RUNNING_NOTE : undefined} onClick={() => onExamine(row.support[0]!.id)}>
                        Examine
                      </button>
                    ) : (
                      <span className="muted">attach a claim first</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted">
            Two hypotheses sharing a supporting claim compete for the same evidence; a contested support claim weakens whichever leans on it.
          </p>
        </section>
      )}
      <ul>
        {dossier.hypotheses.map((item) => (
          <HypothesisLabRow key={item.id} hypothesis={item} claims={dossier.claims} onSave={onSave} />
        ))}
      </ul>
      <section>
        <h2>Frontier watches</h2>
        {dossier.watches.length === 0 && <p className="muted">No watches. Add one from the Inspector.</p>}
        <ul>
          {dossier.watches.map((watch) => (
            <li key={watch.id}>
              <strong>{watch.label}</strong>
              <span className="muted">{watch.recordedAt.slice(0, 10)}</span>
            </li>
          ))}
        </ul>
      </section>
    </article>
  );
}

function hypothesisMatrix(dossier: Dossier) {
  const claimById = new Map(dossier.claims.map((claim) => [claim.id, claim]));
  const examinedClaims = new Set(dossier.agentCampaigns.filter((campaign) => campaign.kind === "tribunal").map((campaign) => campaign.subjectId));
  const rows = dossier.hypotheses.map((hypothesis) => {
    const support = hypothesis.supportClaimIds.map((id) => claimById.get(id)).filter((claim): claim is Claim => Boolean(claim));
    const contested = support.filter((claim) => claim.epistemic.status === "contested" || claim.epistemic.contradictingClaimIds.length > 0);
    const rivals = dossier.hypotheses
      .filter((other) => other.id !== hypothesis.id && other.supportClaimIds.some((id) => hypothesis.supportClaimIds.includes(id)))
      .map((other) => other.text);
    return {
      id: hypothesis.id,
      text: hypothesis.text,
      support,
      contested,
      falsifiable: hypothesis.falsificationCriteria.trim().length > 0,
      rivals,
      examined: support.some((claim) => examinedClaims.has(claim.id)),
    };
  });
  return { rows };
}

function HypothesisLabRow({
  hypothesis,
  claims,
  onSave,
}: {
  hypothesis: Dossier["hypotheses"][number];
  claims: Dossier["claims"];
  onSave: (hypothesisId: string, falsificationCriteria: string, supportClaimIds: string[]) => void;
}) {
  const [criteria, setCriteria] = useState(hypothesis.falsificationCriteria ?? "");
  const [selected, setSelected] = useState<string[]>(hypothesis.supportClaimIds ?? []);
  return (
    <li className="lab-row">
      <p>
        <span className="badge hypothetical">{hypothesis.kind}</span> <strong>{hypothesis.author}</strong> {hypothesis.text}
      </p>
      <label>
        Falsification criteria
        <textarea value={criteria} onChange={(event) => setCriteria(event.target.value)} rows={2} />
      </label>
      <fieldset>
        <legend>Supporting claims (ledger only, not merged)</legend>
        {claims.map((claim) => (
          <label key={claim.id}>
            <input
              type="checkbox"
              checked={selected.includes(claim.id)}
              onChange={(event) => {
                setSelected((current) =>
                  event.target.checked ? [...current, claim.id] : current.filter((id) => id !== claim.id),
                );
              }}
            />
            {clip(claim.text, 100)}
          </label>
        ))}
      </fieldset>
      <button type="button" onClick={() => onSave(hypothesis.id, criteria, selected)}>
        Save lab record
      </button>
    </li>
  );
}

function TimelineView({
  dossier,
  onSelect,
  onGraph,
}: {
  dossier: Dossier;
  onSelect: (event: ReturnType<typeof buildTimeline>[number]) => void;
  onGraph: (event: ReturnType<typeof buildTimeline>[number]) => void;
}) {
  const events = useMemo(() => buildTimeline(dossier), [dossier]);
  const [mode, setMode] = useState<"merged" | "lanes">("merged");
  const [gapDays, setGapDays] = useState(365);
  const [onlyUncertain, setOnlyUncertain] = useState(false);
  const analysis = useMemo(() => analyzeTimeline(events, gapDays), [events, gapDays]);
  const gapAfter = useMemo(() => new Map(analysis.gaps.map((gap) => [gap.beforeId, gap])), [analysis]);
  const shown = onlyUncertain ? events.filter((event) => event.uncertain) : events;

  const row = (event: (typeof events)[number]) => (
    <li key={event.id} className={event.uncertain ? "uncertain" : ""}>
      <time dateTime={event.sortKey}>
        {event.precision === "year" ? event.sortKey.slice(0, 4) : event.precision === "month" ? event.sortKey.slice(0, 7) : event.sortKey.slice(0, 10)}
      </time>
      <strong>
        {event.label}
        {event.uncertain && <span className="badge hypothetical"> {event.precision}-only</span>}
      </strong>
      <span className="badge">{event.sourceKind}</span>
      <button type="button" onClick={() => onSelect(event)} disabled={event.sourceKind === "investigation"}>
        {clip(event.excerpt, 120)}
      </button>
      {event.sourceKind !== "investigation" && (
        <button type="button" className="link" onClick={() => onGraph(event)} title="Select this in the graph">
          graph
        </button>
      )}
    </li>
  );

  return (
    <article className="dossier">
      <header>
        <p className="kicker">Temporal</p>
        <h1>{dossier.investigation.title}</h1>
        <p className="muted">
          Dates from valid-time fields and text. Year-only mentions are uncertain. Gaps are silence in the record, not proof nothing happened.
        </p>
      </header>
      <form className="map-controls" onSubmit={(event) => event.preventDefault()}>
        <label>
          View
          <select value={mode} onChange={(event) => setMode(event.target.value as "merged" | "lanes")}>
            <option value="merged">Merged</option>
            <option value="lanes">By source (compare)</option>
          </select>
        </label>
        <label>
          Gap threshold
          <select value={gapDays} onChange={(event) => setGapDays(Number(event.target.value))}>
            {[30, 90, 180, 365, 730, 1825].map((days) => (
              <option key={days} value={days}>
                {days >= 365 ? `${Math.round(days / 365)} y` : `${days} d`}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input type="checkbox" checked={onlyUncertain} onChange={(event) => setOnlyUncertain(event.target.checked)} />
          Uncertain only ({analysis.uncertain.length})
        </label>
        <span className="muted">
          {events.length} events · {analysis.lanes.length} sources · {analysis.gaps.length} gaps
        </span>
      </form>

      {(analysis.gaps.length > 0 || analysis.divergences.length > 0 || analysis.disagreements.length > 0) && (
        <section className="temporal-findings">
          {analysis.disagreements.length > 0 && (
            <div>
              <h2>One subject, several dates</h2>
              <ul>
                {analysis.disagreements.map((item) => (
                  <li key={item.subject}>
                    <strong>{clip(item.subject, 90)}</strong>
                    <span className="muted"> {item.dates.map((d) => `${d.sortKey.slice(0, 4)} (${clip(d.sourceLabel, 30)})`).join(" vs ")}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {analysis.gaps.length > 0 && (
            <div>
              <h2>Missing intervals</h2>
              <ul>
                {analysis.gaps.map((gap) => (
                  <li key={`${gap.beforeId}-${gap.afterId}`}>
                    <strong>{gap.days.toLocaleString("en-US")} days</strong>
                    <span className="muted"> {gap.from} → {gap.to}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {analysis.divergences.length > 0 && (
            <div>
              <h2>Sources that never overlap</h2>
              <ul>
                {analysis.divergences.map((item) => (
                  <li key={`${item.a.sourceId}-${item.b.sourceId}`}>
                    <strong>{clip(item.a.sourceLabel, 40)}</strong> ends {item.a.last < item.b.first ? item.a.last : item.b.last};{" "}
                    <strong>{clip(item.a.last < item.b.first ? item.b.sourceLabel : item.a.sourceLabel, 40)}</strong> begins{" "}
                    {item.a.last < item.b.first ? item.b.first : item.a.first}
                    <span className="muted"> · {item.separationDays.toLocaleString("en-US")} days apart</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {events.length === 0 && <p className="muted">No dated events yet.</p>}
      {mode === "merged" ? (
        <ol className="timeline">
          {shown.map((event) => (
            <Fragment key={event.id}>
              {row(event)}
              {gapAfter.has(event.id) && (
                <li className="gap">
                  <time />
                  <span className="muted">— {gapAfter.get(event.id)!.days.toLocaleString("en-US")} days with nothing on the record —</span>
                </li>
              )}
            </Fragment>
          ))}
        </ol>
      ) : (
        <section className="lanes">
          {analysis.lanes.map((lane) => (
            <div key={lane.sourceId} className="lane">
              <h2>
                {clip(lane.sourceLabel, 60)} <span className="muted">{lane.first} → {lane.last}</span>
              </h2>
              <ol className="timeline">{lane.events.filter((event) => !onlyUncertain || event.uncertain).map((event) => row(event))}</ol>
            </div>
          ))}
        </section>
      )}
    </article>
  );
}

/**
 * The model fabric: which lane answers which role, whether each lane is reachable, and the last
 * golden-set measurement per model. A lane that has never been measured says so.
 */
function FabricPanel({ health }: { health: Health | null }) {
  const [reports, setReports] = useState<GoldenReport[]>([]);
  const [running, setRunning] = useState<"light" | "deep" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    api
      .goldenReports()
      .then(setReports)
      .catch(() => undefined);
  }, []);
  const run = (tier: "light" | "deep") => {
    setRunning(tier);
    setNote(null);
    api
      .runGolden(tier)
      .then((report) => {
        setReports((current) => [report, ...current.filter((item) => item.model !== report.model)]);
        setNote(`${report.model}: ${report.passed}/${report.total} passed in ${Math.round(report.ms / 1000)}s.`);
      })
      .catch((error: unknown) => setNote(message(error)))
      .finally(() => setRunning(null));
  };
  const lanes = health?.lanes ?? [];
  const reportFor = (model: string) => reports.find((item) => item.model === model);
  return (
    <section>
      <h2>Model fabric</h2>
      {health ? (
        <p className="muted small">
          Contract {health.contract}. Light roles (planner, investigator) and deep roles (evidence, skeptic, source, adjudicator) may use different
          lanes; the ledger records the model that answered each step.
        </p>
      ) : (
        <p className="muted">Health not loaded.</p>
      )}
      {health?.warnings.map((warning) => (
        <p key={warning} className="warn">
          {warning}
        </p>
      ))}
      {lanes.length === 0 && health?.model ? <p className="muted">Single lane: {health.model}.</p> : null}
      <ul className="lanes">
        {lanes.map((lane) => {
          const report = reportFor(lane.model);
          return (
            <li key={`${lane.tier}-${lane.model}-${lane.source}`}>
              <span className={`badge ${lane.reachable ? "auto" : "pending"}`}>{lane.reachable ? "reachable" : "down"}</span>
              <span className="kind">{lane.tier}</span>
              <span>{lane.model}</span>
              <span className="muted small">{lane.roles.length > 0 ? lane.roles.join(", ") : "panel only"}</span>
              <span className="muted small">
                {report ? `golden ${report.passed}/${report.total} · ${report.parseFailures} parse failure(s) · ${report.contract}` : "not yet measured"}
              </span>
              {!lane.reachable && <span className="muted small">{lane.detail}</span>}
            </li>
          );
        })}
      </ul>
      <p className="muted small">
        The golden set runs four investigations with known ground truth on throwaway ledgers: plan contract, grounded retrieval, no fabrication,
        conflict named. Verdicts come from traces and the ledger, not from the model.
      </p>
      <button type="button" disabled={running !== null || !health?.model} onClick={() => run("light")}>
        {running === "light" ? "Measuring light lane…" : "Measure light lane"}
      </button>
      <button type="button" disabled={running !== null || !health?.model} onClick={() => run("deep")}>
        {running === "deep" ? "Measuring deep lane…" : "Measure deep lane"}
      </button>
      {note && <p className="muted">{note}</p>}
      {reports.map((report) => (
        <details key={report.model} className="golden">
          <summary>
            {report.model} · {report.passed}/{report.total} · {report.ranAt.slice(0, 16).replace("T", " ")}
          </summary>
          <ul>
            {report.cases.map((item) => (
              <li key={item.name}>
                <span className={`badge ${item.passed ? "auto" : "pending"}`}>{item.passed ? "pass" : "fail"}</span>
                <strong>{item.name}</strong> <span className="muted small">{item.truth}</span>
                <div className="small">
                  {item.detail} · {item.turns} turn(s), {item.toolCalls} tool call(s), {item.parseFailures} parse failure(s), {Math.round(item.ms / 100) / 10}s
                </div>
              </li>
            ))}
          </ul>
        </details>
      ))}
    </section>
  );
}

function AgentsView({
  dossier,
  modelNote,
  health,
  busy,
  onInvestigate,
  onTribunal,
  onFrontier,
  onScheduleSaved,
  onRaiseBudget,
  onSelectSubject,
  onPolicy,
}: {
  dossier: Dossier;
  modelNote: string;
  health: Health | null;
  /** A campaign launched from this workbench is running; launch controls wait for it. */
  busy: boolean;
  onInvestigate: (subjectId: string, objective?: string) => void;
  onTribunal: (claimId: string) => void;
  onFrontier: () => void;
  onScheduleSaved: (dossier: Dossier) => void;
  onRaiseBudget: (limit: number) => void;
  onSelectSubject: (subjectId: string) => void;
  onPolicy: (input: { autoFetch?: boolean; autoBurrow?: boolean; allowedHosts?: string[]; maxTurnsPerPass?: number }) => void;
}) {
  const steps = dossier.operations.filter((operation) => operation.kind.startsWith("agent."));
  // A web search is a tool call with its own step kind, so the query, the backend and the number of leads are on the record.
  const searchSteps = steps.filter((operation) => operation.kind === "agent.search");
  const toolSteps = steps.filter((operation) => operation.kind === "agent.tool" || operation.kind === "agent.search");
  const usedBudget = dossier.operations.filter((operation) => operation.kind.startsWith("agent.")).length;
  const ledgerUsed = dossier.operations.length;
  const cap = dossier.investigation.toolCallLimit;
  const nearCap = ledgerUsed >= cap * 0.8;
  const [activeCampaigns, setActiveCampaigns] = useState<ActiveCampaign[]>([]);
  useEffect(() => {
    let cancelled = false;
    const poll = () => {
      api
        .activeCampaigns(dossier.investigation.id)
        .then((items) => {
          if (!cancelled) setActiveCampaigns(items);
        })
        .catch(() => undefined);
    };
    poll();
    const timer = setInterval(poll, 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [dossier.investigation.id, dossier.eventCount]);
  const subjectLabel = (subjectId: string) =>
    dossier.claims.find((item) => item.id === subjectId)?.text ??
    dossier.entities.find((item) => item.id === subjectId)?.name ??
    dossier.artifacts.find((item) => item.id === subjectId)?.title ??
    subjectId;
  return (
    <article className="dossier">
      <header>
        <p className="kicker">Agents</p>
        <h1>{dossier.investigation.title}</h1>
        <p className="muted">{modelNote}</p>
      </header>
      <section>
        <h2>Operations monitor</h2>
        <p className="muted">
          Ledger operations {ledgerUsed} / cap {cap} · agent steps {usedBudget} · tool calls logged {toolSteps.length} · web searches {searchSteps.length}
        </p>
        <p className="muted small">
          Web search: {health ? health.search.detail : "not loaded"} Results are leads, not evidence: a page counts only once an agent has fetched
          and preserved it.
        </p>
        {nearCap ? <p className="warn">The ledger cap is nearly spent. Agents stop writing when it is reached.</p> : null}
        <button type="button" onClick={() => onRaiseBudget(cap * 2)}>
          Raise cap to {cap * 2}
        </button>
      </section>
      <FabricPanel health={health} />
      <section>
        <h2>Active campaigns</h2>
        {activeCampaigns.length === 0 && <p className="muted">No agent is running right now.</p>}
        <ul className="campaigns">
          {activeCampaigns.map((campaign) => (
            <li key={campaign.id}>
              <span className={`badge ${campaign.stopping ? "pending" : campaign.paused ? "hypothetical" : "auto"}`}>
                {campaign.stopping ? "stopping" : campaign.paused ? "paused" : "running"}
              </span>
              <span className="kind">{campaign.kind}</span>
              <span>{clip(subjectLabel(campaign.subjectId), 80)}</span>
              <span className="muted small">
                {campaign.steps} step{campaign.steps === 1 ? "" : "s"} since {campaign.startedAt.slice(11, 19)}
                {campaign.pausedAt ? ` · paused ${campaign.pausedAt.slice(11, 19)}` : ""}
              </span>
              {!campaign.stopping && (
                <button
                  type="button"
                  title="Lanes finish the call in flight, then wait before their next model call. Resume continues with the same budget."
                  onClick={() => {
                    api
                      .pauseCampaign(campaign.id, campaign.paused ? "resume" : "pause")
                      .then((next) => setActiveCampaigns((current) => current.map((item) => (item.id === next.id ? next : item))))
                      .catch(() => undefined);
                  }}
                >
                  {campaign.paused ? "Resume" : "Pause"}
                </button>
              )}
              {!campaign.stopping && (
                <button
                  type="button"
                  onClick={() => {
                    api
                      .stopCampaign(campaign.id)
                      .then((next) => setActiveCampaigns((current) => current.map((item) => (item.id === next.id ? next : item))))
                      .catch(() => undefined);
                  }}
                >
                  Terminate
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2>Frontier</h2>
        <p className="muted">
          One pass: re-fetch watched sources, fetch cited sources that are not held, then burrow conflicts and open questions. Every
          target becomes a campaign; subjects worked in the last 6h are skipped.
        </p>
        <button type="button" disabled={busy} title={busy ? RUNNING_NOTE : undefined} onClick={onFrontier}>
          {busy ? "A campaign is running…" : "Run a Frontier pass"}
        </button>
        <button
          type="button"
          onClick={() => {
            api
              .scheduleFrontier(dossier.investigation.id, 24)
              .then((next) => {
                onScheduleSaved(next);
              })
              .catch(() => undefined);
          }}
        >
          Schedule daily Frontier
        </button>
        {dossier.frontierSchedule && (
          <p className="muted">
            Scheduled every {dossier.frontierSchedule.intervalHours}h · next due{" "}
            {dossier.frontierSchedule.nextDueAt.slice(0, 16).replace("T", " ")}
          </p>
        )}
      </section>
      <section>
        <h2>Execution contract</h2>
        <p className="muted">
          What the Frontier may do unasked. Everything else is listed below as a pending decision. Each change is appended to the
          ledger.
        </p>
        {/* The text boxes keep what was typed until they lose focus, so they are rebuilt whenever the
            recorded contract is a different one: another investigation, a saved change, a time-travel frame. */}
        <div className="policy" key={`${dossier.investigation.id}:${dossier.frontierPolicy.recordedAt}`}>
          <label>
            <input
              type="checkbox"
              checked={dossier.frontierPolicy.autoFetch}
              onChange={(event) => onPolicy({ autoFetch: event.target.checked })}
            />
            Fetch sources automatically
          </label>
          <label>
            <input
              type="checkbox"
              checked={dossier.frontierPolicy.autoBurrow}
              onChange={(event) => onPolicy({ autoBurrow: event.target.checked })}
            />
            Burrow automatically
          </label>
          <label>
            Authorized hosts
            <input
              type="text"
              defaultValue={dossier.frontierPolicy.allowedHosts.join(", ")}
              placeholder="any host (comma-separated to restrict)"
              onBlur={(event) => {
                const hosts = event.target.value.split(/[,\s]+/).filter(Boolean);
                if (hosts.join(",") !== dossier.frontierPolicy.allowedHosts.join(",")) onPolicy({ allowedHosts: hosts });
              }}
            />
          </label>
          <label>
            Turns per pass
            <input
              type="number"
              min={1}
              max={200}
              defaultValue={dossier.frontierPolicy.maxTurnsPerPass}
              onBlur={(event) => {
                const value = Number(event.target.value);
                if (value > 0 && value !== dossier.frontierPolicy.maxTurnsPerPass) onPolicy({ maxTurnsPerPass: value });
              }}
            />
          </label>
        </div>
      </section>
      <section>
        <h2>Research opportunities</h2>
        {dossier.opportunities.length === 0 && <p className="muted">Nothing is waiting: no watches, open questions, or echoes to act on.</p>}
        <ol className="opportunities">
          {dossier.opportunities.map((item) => (
            <li key={`${item.kind}-${item.target ?? item.subjectId}`} className={item.automatic ? "" : "pending"}>
              <div>
                <span className={`badge ${item.automatic ? "auto" : "pending"}`}>{item.automatic ? "auto" : "pending decision"}</span>
                <span className="kind">{item.kind.replace(/_/g, " ")}</span>
                <span className="score">{item.score}</span>
              </div>
              <button type="button" className="link" onClick={() => onSelectSubject(item.subjectId)}>
                {item.label}
              </button>
              <p className="muted small">{item.reasons.join(" · ")}</p>
              {!item.automatic && item.kind !== "change_check" && item.kind !== "missing_source" ? (
                <div className="drop-actions">
                  <button type="button" disabled={busy} title={busy ? RUNNING_NOTE : undefined} onClick={() => onInvestigate(item.subjectId)}>
                    Approve: burrow now
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      </section>
      <section>
        <h2>Discovery briefings</h2>
        {dossier.briefings.length === 0 && <p className="muted">No Frontier pass has reported yet.</p>}
        <ol className="briefings">
          {[...dossier.briefings].reverse().map((briefing) => (
            <li key={briefing.id}>
              <strong>{briefing.title}</strong>
              <span className="muted"> · {briefing.recordedAt.slice(0, 16).replace("T", " ")}</span>
              <ul>
                {briefing.lines.map((line, index) => (
                  <li key={`${briefing.id}-${index}`}>
                    {line.subjectId ? (
                      <button type="button" className="link" onClick={() => onSelectSubject(line.subjectId!)}>
                        {line.text}
                      </button>
                    ) : (
                      line.text
                    )}
                  </li>
                ))}
              </ul>
              {briefing.actions.length > 0 && (
                <p className="muted small">Next: {briefing.actions.join(" ")}</p>
              )}
            </li>
          ))}
        </ol>
      </section>
      <section>
        <h2>Launch</h2>
        <ul>
          {dossier.claims.map((claim) => (
            <li key={claim.id}>
              <span>{claim.text}</span>
              <div className="drop-actions">
                <button type="button" disabled={busy} title={busy ? RUNNING_NOTE : undefined} onClick={() => onInvestigate(claim.id)}>
                  Investigate
                </button>
                <button type="button" disabled={busy} title={busy ? RUNNING_NOTE : undefined} onClick={() => onTribunal(claim.id)}>
                  Tribunal
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2>Hypotheses</h2>
        {dossier.hypotheses.length === 0 && <p className="muted">Agents have not stored an inference yet.</p>}
        <ul>
          {dossier.hypotheses.map((item) => (
            <li key={item.id}>
              <span className="badge hypothetical">{item.kind}</span>
              <strong>{item.author}</strong>
              <span>{item.text}</span>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2>Campaigns</h2>
        {dossier.agentCampaigns.length === 0 && <p className="muted">No agent campaigns recorded yet.</p>}
        <ul>
          {dossier.agentCampaigns.map((campaign) => (
            <li key={campaign.id}>
              <strong>{campaign.kind}</strong>
              <span>
                {campaign.recordedAt.slice(0, 19).replace("T", " ")} · subject {campaign.subjectId.slice(0, 8)}
                {campaign.objective ? ` · fork: ${clip(campaign.objective, 70)}` : ""}
              </span>
              {campaign.outcome && (
                <span className="muted">
                  {" "}
                  · ledger +{campaign.outcome.hypotheses} hyp, +{campaign.outcome.artifacts} art, +{campaign.outcome.claims} claims, +{campaign.outcome.openQuestions} questions
                </span>
              )}
              {campaign.branches.length > 0 && (
                <table className="branch-ledger">
                  <thead>
                    <tr>
                      <th>Branch purpose</th>
                      <th>Status</th>
                      <th>Trail</th>
                      <th>Evidence</th>
                      <th>Criterion</th>
                      <th>Next</th>
                    </tr>
                  </thead>
                  <tbody>
                    {campaign.branches.map((branch, index) => (
                      <tr key={`${campaign.id}-${index}`}>
                        <td>
                          <span className="kind">{branch.role}</span> {clip(branch.objective, 90)}
                          {branch.gain ? (
                            <div className="muted small" title="Expected information gain: relevance to the subject × novelty against what the ledger already holds">
                              gain {branch.gain.gain} · relevance {branch.gain.relevance} · novelty {branch.gain.novelty}
                            </div>
                          ) : null}
                        </td>
                        <td>
                          <em>{branch.status}</em>
                          {branch.skipReason ? <div className="muted small">{branch.skipReason}</div> : null}
                        </td>
                        <td className="muted">
                          {branch.depth} step{branch.depth === 1 ? "" : "s"} · {branch.turns} turns · {branch.toolCalls} tools
                        </td>
                        <td>
                          {branch.retrieved} grounded · {branch.inferred} inferred{branch.unverified ? ` · ${branch.unverified} unverified` : ""}
                        </td>
                        <td>
                          {branch.done ? (
                            <span className={`badge ${branch.criterion === "met" ? "independently_corroborated" : "hypothetical"}`} title={branch.done}>
                              {branch.criterion}
                            </span>
                          ) : (
                            <span className="muted">none stated</span>
                          )}
                        </td>
                        <td>
                          {branch.nextActions.length === 0 ? (
                            <span className="muted">—</span>
                          ) : (
                            branch.nextActions.slice(0, 2).map((action) => (
                              <button key={action} type="button" className="link" disabled={busy} title={busy ? RUNNING_NOTE : action} onClick={() => onInvestigate(campaign.subjectId, action)}>
                                {branch.status === "completed" ? "fork" : "resume"}: {clip(action, 60)}
                              </button>
                            ))
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <ol className="campaign-traces">
                {campaign.traces.map((trace, index) => (
                  <li key={trace.taskId} className={index === 0 ? "branch-root" : "branch-child"}>
                    <span>{trace.role}</span>
                    <em>{trace.status}</em>
                    <span className="muted">tools {trace.toolCalls ?? 0}</span>
                    <span>
                      {trace.findings.map((finding) => `${finding.kind}: ${finding.text}`).join(" | ") || trace.uncertainty || "—"}
                    </span>
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2>Step log</h2>
        {steps.length === 0 && <p className="muted">No agent step operations in this investigation.</p>}
        <ol className="ops">
          {steps.map((operation) => (
            <li key={operation.id} className={operation.kind === "agent.search" ? "search-step" : ""}>
              <span>{operation.recordedAt.slice(0, 19).replace("T", " ")}</span>
              <strong>{operation.kind}</strong>
              <em>{operation.kind === "agent.search" ? "leads only" : operation.status}</em>
              <span>{operation.summary}</span>
            </li>
          ))}
        </ol>
      </section>
    </article>
  );
}

function download(filename: string, contents: string) {
  const blob = new Blob([contents], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Something failed.";
}

function tribunalStatus(result: TribunalResult): string {
  const roles = result.traces.map((trace) => `${trace.role}:${trace.status}`).join(", ");
  const recorded = result.recordedContradictions.length;
  const verb = result.terminated ? "terminated" : "finished";
  const outcome =
    recorded > 0
      ? `Tribunal ${verb} (${roles}). Adjudicator recorded ${recorded} contradiction${recorded === 1 ? "" : "s"} on the ledger.`
      : `Tribunal ${verb} (${roles}). No new contradiction recorded.`;
  return `${outcome}${result.recorded === false ? NOT_RECORDED : ""}`;
}
