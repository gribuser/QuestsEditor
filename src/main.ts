import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { loadQuestSourcesFromTauri, type LoadedQuestData } from "./data/loadSources";
import { buildQuestGraph, buildReplicaLines } from "./model/questGraph";
import { collectQuestLocalizationTokens, missingLanguagesForTokens } from "./model/localizationGaps";
import { DraftSession } from "./model/draftStore";
import type { QuestDefinition } from "./lua/types";
import { QuestCanvasView } from "./canvas/QuestCanvas";
import { DetailsPanelView } from "./ui/DetailsPanel";
import { showConfirmModal, showMessageModal } from "./ui/modal";
import { canvasFolderKey, loadSettings, saveSettings } from "./settings";
import { isStringEditingTarget } from "./ui/focusUtils";
import { ensureSharedDatalists } from "./triggers/triggerCatalog";

const DEFAULT_FOLDER = "C:\\Work\\Primitive\\Content";
const STORAGE_KEY = "questseditor.contentFolder";

let currentFolder = localStorage.getItem(STORAGE_KEY) || DEFAULT_FOLDER;
let data: LoadedQuestData | null = null;
let quests: QuestDefinition[] = [];
let session = new DraftSession(new Map());
let lastEdgeCount = 0;

function formatDisplayPath(path: string): string {
  return path.replace(/\//g, "\\");
}

async function updateWindowTitle(folder: string, hasChanges = false): Promise<void> {
  await getCurrentWindow().setTitle(`QuestsEditor${hasChanges ? " *" : ""}: ${formatDisplayPath(folder)}`);
}

function refreshLocalizationWarnings(): void {
  const langs = [
    { id: "en", label: "EN" },
    ...session.listPoSources().map((src) => ({ id: src.lang, label: src.lang.slice(0, 2).toUpperCase() })),
  ];
  const missing = new Map<string, string[]>();
  for (const q of quests) {
    const tokens = collectQuestLocalizationTokens(q, session);
    const labels = missingLanguagesForTokens(tokens, langs, (langId, tok) => session.getTextForLang(langId, tok));
    if (labels.length > 0) {
      missing.set(q.id, labels);
    }
  }
  canvas.setMissingLocalizations(missing);
}

function refreshDirtyUi(): void {
  const dirty = session.dirtyQuestIds(quests);
  canvas.setDirtyQuests(dirty);
  canvas.setUndoRedoState(session.canUndo, session.canRedo);
  refreshLocalizationWarnings();
  void updateWindowTitle(currentFolder, dirty.size > 0);
}

function syncTitlesAfterHistory(): void {
  for (const q of quests) {
    if (!q.hasPlayerQuest) {
      continue;
    }
    const token = session.getTitleTokenDraft(q).trim();
    const titleText = token ? session.getTextForLang("en", token) : null;
    canvas.updateCardTitle(q.id, titleText, token || q.titleToken);
    canvas.updateCardReplicas(q.id, computeDraftReplicas(q));
  }
}

function computeDraftReplicas(q: QuestDefinition): string[] {
  const drafts = session.getStageDrafts(q);
  const tokens: string[] = [];
  q.stages.forEach((st, i) => {
    if (session.isStageRemoved(q, st.index)) return;
    for (const rd of drafts[i].dialogue) {
      if (rd.present && rd.tokenText.trim()) tokens.push(rd.tokenText.trim());
    }
  });
  return buildReplicaLines(tokens, (t) => session.getTextForLang("en", t));
}

function performUndo(): void {
  if (session.undo()) {
    renderDetails();
    refreshDirtyUi();
    syncTitlesAfterHistory();
  }
}

function performRedo(): void {
  if (session.redo()) {
    renderDetails();
    refreshDirtyUi();
    syncTitlesAfterHistory();
  }
}

function findQuestById(id: string | null): QuestDefinition | null {
  if (!id) {
    return null;
  }
  return quests.find((q) => q.id === id) ?? null;
}

function renderDetails(): void {
  details.render(findQuestById(canvas.getSelectedId()));
}

async function reloadFolder(
  folder: string,
  options?: { preserveView?: boolean; keepDirty?: boolean },
): Promise<void> {
  canvas.setStatus(`Loading ${folder}...`);
  try {
    const loaded = await loadQuestSourcesFromTauri(folder);
    data = loaded;
    quests = loaded.quests;
    ensureSharedDatalists(loaded.catalog, loaded.quests.map((q) => q.id));
    if (!options?.keepDirty) {
      session = new DraftSession(loaded.csvTexts, loaded.poSources, {
        catalog: loaded.catalog,
        questNames: loaded.quests.map((q) => q.id),
        files: loaded.files,
      });
    }

    const graph = buildQuestGraph(quests, loaded.csvTexts);
    lastEdgeCount = graph.edges.length;
    canvas.flushViewChange();
    currentFolder = folder;
    localStorage.setItem(STORAGE_KEY, currentFolder);
    canvas.setGraph(graph, {
      preserveView: options?.preserveView,
      preservePositions: options?.preserveView,
      savedView: options?.preserveView ? null : settings.canvasViews[canvasFolderKey(folder)] ?? null,
    });
    refreshDirtyUi();
    renderDetails();

    if (loaded.parseErrors.length > 0) {
      canvas.setStatus(
        `Loaded with ${loaded.parseErrors.length} parse errors: ${loaded.parseErrors.join(" | ")}`,
        true,
      );
    }
  } catch (err) {
    canvas.setStatus(`Load failed: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

function requestReloadOrOpen(action: () => void): void {
  const dirty = session.dirtyQuestIds(quests);
  if (dirty.size > 0) {
    showConfirmModal(
      "Discard unsaved changes?",
      `You have unsaved changes in ${dirty.size} quest${dirty.size === 1 ? "" : "s"}. Discard them and reload from disk?`,
      action,
    );
  } else {
    action();
  }
}

async function openFolderDialog(): Promise<void> {
  try {
    const selected = await open({
      directory: true,
      multiple: false,
      title: "Open Content folder",
      defaultPath: currentFolder,
    });
    if (typeof selected === "string" && selected.length > 0) {
      requestReloadOrOpen(() => void reloadFolder(selected));
    }
  } catch (err) {
    canvas.setStatus(`Open folder failed: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

async function saveAll(): Promise<void> {
  if (!data) {
    return;
  }
  const plan = session.buildSavePlan(quests, data.files, data.csvFile);

  if (plan.errors.length > 0) {
    const preview = plan.errors.slice(0, 15).join("\n");
    const more = plan.errors.length > 15 ? `\n...and ${plan.errors.length - 15} more` : "";
    showMessageModal("Cannot save", `Fix invalid fields first:\n\n${preview}${more}`);
    return;
  }

  if (plan.writes.length === 0) {
    canvas.setStatus("Nothing to save — no changes.");
    return;
  }

  try {
    const hashes = await invoke<Record<string, string>>("write_files", { writes: plan.writes });
    session.markSaved(data.files, data.csvFile, hashes, plan.plannedTexts);
    refreshDirtyUi();
    renderDetails();
    syncTitlesAfterHistory();
    const count = Object.keys(hashes).length;
    canvas.setStatus(
      `Saved ${count} file${count === 1 ? "" : "s"}. ${quests.length} quests, ${lastEdgeCount} links.`,
    );
  } catch (err) {
    showMessageModal("Save failed", err instanceof Error ? err.message : String(err));
  }
}

const app = document.querySelector<HTMLElement>("#app")!;
const settings = loadSettings();

const canvas = new QuestCanvasView(app, {
  onOpenFolder: () => void openFolderDialog(),
  onReload: () =>
    requestReloadOrOpen(() => void reloadFolder(currentFolder, { preserveView: true })),
  onSave: () => void saveAll(),
  onSelectQuest: () => renderDetails(),
  onTriggerTabClick: (args) => {
    details.triggerTabTarget = { section: args.section, eventName: args.eventName };
  },
  onUndo: () => performUndo(),
  onRedo: () => performRedo(),
  onDetailsWidthChange: (widthPx) => {
    settings.detailsPanelWidth = widthPx;
    saveSettings(settings);
  },
  onViewChange: (view) => {
    settings.canvasViews[canvasFolderKey(currentFolder)] = view;
    saveSettings(settings);
  },
});
canvas.setDetailsPanelWidth(settings.detailsPanelWidth);

window.addEventListener("pagehide", () => canvas.flushViewChange());
window.addEventListener("beforeunload", () => canvas.flushViewChange());

const details = new DetailsPanelView(
  canvas.getDetailsElement(),
  () => session,
  () => {
    refreshDirtyUi();
    const selected = findQuestById(canvas.getSelectedId());
    if (selected) {
      const token = session.getTitleTokenDraft(selected).trim();
      const titleText = token ? session.getTextForLang("en", token) : null;
      canvas.updateCardTitle(selected.id, titleText, token || selected.titleToken);
      canvas.updateCardReplicas(selected.id, computeDraftReplicas(selected));
    }
  },
  () => quests,
);

window.addEventListener("keydown", (e) => {
  const modalOpen = Boolean(document.querySelector(".modal-backdrop"));
  if (e.key === "Escape" && !modalOpen && canvas.getSelectedId()) {
    canvas.deselect();
  }
  if (!(e.ctrlKey || e.metaKey) || e.altKey) {
    return;
  }
  const key = e.key.toLowerCase();
  if (key === "s") {
    e.preventDefault();
    void saveAll();
    return;
  }
  if (modalOpen) {
    return;
  }
  if (key === "z") {
    if (isStringEditingTarget(e.target)) {
      return;
    }
    e.preventDefault();
    if (e.shiftKey) {
      performRedo();
    } else {
      performUndo();
    }
    return;
  }
  if (key === "y") {
    if (isStringEditingTarget(e.target)) {
      return;
    }
    e.preventDefault();
    performRedo();
  }
});

void reloadFolder(currentFolder);
