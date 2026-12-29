import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { loadQuestSourcesFromTauri, type DialogAvatar, type LoadedQuestData } from "./data/loadSources";
import { buildQuestGraph, buildReplicaLines } from "./model/questGraph";
import { collectQuestLocalizationTokens, missingLanguagesForTokens } from "./model/localizationGaps";
import { computeQuestErrorReasons } from "./model/questErrors";
import { DraftSession } from "./model/draftStore";
import type { LoadedFile, QuestDefinition } from "./lua/types";
import { QuestCanvasView } from "./canvas/QuestCanvas";
import { DetailsPanelView } from "./ui/DetailsPanel";
import { showConfirmModal, showMessageModal } from "./ui/modal";
import { showAddQuestModal } from "./ui/addQuestModal";
import { normalizeNewQuestRelativeFile } from "./lua/newQuestTemplate";
import { ProductionView } from "./production/ProductionView";
import { canvasFolderKey, loadSettings, saveSettings } from "./settings";
import { isStringEditingTarget } from "./ui/focusUtils";
import { ensureSharedDatalists } from "./triggers/triggerCatalog";

const DEFAULT_FOLDER = "C:\\Work\\Primitive\\Content";
const STORAGE_KEY = "questseditor.contentFolder";

let currentFolder = localStorage.getItem(STORAGE_KEY) || DEFAULT_FOLDER;
let data: LoadedQuestData | null = null;
let quests: QuestDefinition[] = [];
let avatars: DialogAvatar[] = [];
let session = new DraftSession(new Map());
let lastEdgeCount = 0;
let graphQuestIdsKey = "";

function allQuests(): QuestDefinition[] {
  return [...quests, ...session.getAddedQuestDefinitions()];
}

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
  for (const q of allQuests()) {
    const tokens = collectQuestLocalizationTokens(q, session);
    const labels = missingLanguagesForTokens(tokens, langs, (langId, tok) => session.getTextForLang(langId, tok));
    if (labels.length > 0) {
      missing.set(q.id, labels);
    }
  }
  canvas.setMissingLocalizations(missing);
}

function refreshQuestErrors(): void {
  const errors = new Map<string, string[]>();
  for (const q of allQuests()) {
    const reasons = computeQuestErrorReasons(q, session, avatars);
    if (reasons.length > 0) {
      errors.set(q.id, reasons);
    }
  }
  canvas.setQuestErrors(errors);
}

function syncQuestGraphMembership(): void {
  if (!data) return;
  const all = allQuests();
  const key = all.map((q) => q.id).join("\u0000");
  if (key === graphQuestIdsKey) {
    return;
  }
  graphQuestIdsKey = key;
  const graph = buildQuestGraph(all, session.getCsvSnapshot());
  lastEdgeCount = graph.edges.length;
  canvas.setGraph(graph, { preserveView: true, preservePositions: true });
}

function refreshDirtyUi(): void {
  syncQuestGraphMembership();
  const dirty = session.dirtyQuestIds(allQuests());
  canvas.setDirtyQuests(dirty);
  canvas.setUndoRedoState(session.canUndo, session.canRedo);
  refreshLocalizationWarnings();
  refreshQuestErrors();
  void updateWindowTitle(currentFolder, dirty.size > 0);
}

function syncTitlesAfterHistory(): void {
  for (const q of allQuests()) {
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
    refreshDirtyUi();
    renderDetails();
    syncTitlesAfterHistory();
  }
}

function performRedo(): void {
  if (session.redo()) {
    refreshDirtyUi();
    renderDetails();
    syncTitlesAfterHistory();
  }
}

function findQuestById(id: string | null): QuestDefinition | null {
  if (!id) {
    return null;
  }
  return allQuests().find((q) => q.id === id) ?? null;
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
    avatars = loaded.avatars;
    ensureSharedDatalists(
      loaded.catalog,
      [...new Set(["Bootstrap", ...loaded.quests.map((q) => q.id)])],
    );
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
    graphQuestIdsKey = allQuests().map((q) => q.id).join("\u0000");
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
  const dirty = session.dirtyQuestIds(allQuests());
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
  const plan = session.buildSavePlan(allQuests(), data.files, data.csvFile);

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
      `Saved ${count} file${count === 1 ? "" : "s"}. ${allQuests().length} quests, ${lastEdgeCount} links.`,
    );
  } catch (err) {
    showMessageModal("Save failed", err instanceof Error ? err.message : String(err));
  }
}

function openAddQuestDialog(): void {
  if (!data) return;
  const loadedData = data;
  const all = allQuests();
  const selectedIdRaw = canvas.getSelectedId();
  const selectedQuestId = selectedIdRaw && selectedIdRaw !== "Bootstrap" ? selectedIdRaw : null;
  const selectedQuest = selectedIdRaw ? findQuestById(selectedIdRaw) : null;
  const defaultTargetPath = selectedQuest ? selectedQuest.sourcePath : null;

  const sourceFiles = session
    .getAllSourceFiles(loadedData.files)
    .filter((f) => f.path.toLowerCase().endsWith(".lua"));

  const defaultDirRel = (() => {
    if (defaultTargetPath) {
      const m = defaultTargetPath.replace(/\\/g, "/").match(/^Lua\/200_GameProgress\/([^/]+)\//i);
      if (m) return m[1];
    }
    return sourceFiles.some((f) => f.path.startsWith("Lua/200_GameProgress/10_Intro/")) ? "10_Intro" : "";
  })();

  const contentFolderPosix = currentFolder.replace(/\\/g, "/").replace(/\/+$/, "");

  showAddQuestModal({
    existingQuestIds: all.map((q) => q.id),
    sourceFiles: sourceFiles.map((f) => ({ path: f.path, absPath: f.absPath, hash: f.hash })),
    selectedQuestId,
    defaultTargetPath,
    defaultDirRel,
    onSubmit: (params) => {
      try {
        if (allQuests().some((q) => q.id === params.questName) || params.questName.toLowerCase() === "bootstrap") {
          return `Quest "${params.questName}" already exists or is reserved`;
        }

        const combinedFiles = session.getAllSourceFiles(loadedData.files);
        let targetFile: LoadedFile | null = null;
        let isNewFile = false;

        if (params.isNewFile) {
          const norm = normalizeNewQuestRelativeFile(params.newRelFileInput);
          if (!norm.ok) return norm.error;

          const dirPrefixLower = (norm.dirRel ? `Lua/200_GameProgress/${norm.dirRel}/` : "Lua/200_GameProgress/").toLowerCase();
          const existingSamePath = combinedFiles.find((f) => f.path.toLowerCase() === norm.relPath.toLowerCase());
          if (existingSamePath && existingSamePath.hash !== "") {
            return `File already exists: ${norm.relPath} — choose it from the file list`;
          }
          for (const f of combinedFiles) {
            const fpNorm = f.path.replace(/\\/g, "/");
            const fpDir = fpNorm.slice(0, fpNorm.lastIndexOf("/") + 1).toLowerCase();
            if (fpDir !== dirPrefixLower) continue;
            const base = fpNorm.slice(fpNorm.lastIndexOf("/") + 1);
            const m = base.match(/^(\d+)_/);
            if (m && Number(m[1]) === norm.prefixNum && f.path.toLowerCase() !== norm.relPath.toLowerCase()) {
              return `Numeric prefix ${norm.prefixNum}_ is already used by "${base}" in this folder — choose another leading number`;
            }
          }

          if (existingSamePath) {
            targetFile = existingSamePath;
            isNewFile = false;
          } else {
            const template =
              combinedFiles.find((f) => f.hash !== "" && f.path.toLowerCase().startsWith(dirPrefixLower)) ??
              combinedFiles.find((f) => f.hash !== "") ??
              null;
            targetFile = {
              path: norm.relPath,
              absPath: `${contentFolderPosix}/${norm.relPath}`,
              text: "",
              encoding: template?.encoding ?? "utf-8",
              hasBom: template?.hasBom ?? true,
              hash: "",
            };
            isNewFile = true;
          }
        } else {
          if (!params.selectedSourceFile) return "Choose a target file";
          targetFile = combinedFiles.find((f) => f.path === params.targetPath) ?? null;
          if (!targetFile) return `Target file not found: ${params.targetPath}`;
          isNewFile = targetFile.hash === "";
        }

        const created = session.createQuestDraft({
          id: params.questName,
          targetFile,
          isNewFile,
          startedOnQuestId: selectedQuestId,
        });
        ensureSharedDatalists(loadedData.catalog, [...new Set(["Bootstrap", ...allQuests().map((q) => q.id)])]);
        refreshDirtyUi();
        syncTitlesAfterHistory();
        canvas.selectQuest(created.id);
        canvas.ensureQuestCardVisible(created.id);
        renderDetails();
        canvas.setStatus(`Added quest ${created.id} (unsaved draft — press Save to write to disk)`);
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    },
  });
}

const app = document.querySelector<HTMLElement>("#app")!;
app.innerHTML = `
  <nav class="app-mode-tabs" role="tablist" aria-label="Editor sections">
    <button type="button" class="app-mode-tab active" id="mode-tab-quests" role="tab" aria-selected="true">Quests</button>
    <button type="button" class="app-mode-tab" id="mode-tab-production" role="tab" aria-selected="false">Production</button>
  </nav>
  <div id="quests-pane" class="app-mode-pane"></div>
  <div id="production-pane" class="app-mode-pane" hidden></div>
`;
const questsPane = app.querySelector<HTMLElement>("#quests-pane")!;
const productionPane = app.querySelector<HTMLElement>("#production-pane")!;
const productionView = new ProductionView(productionPane, {
  getContentFolder: () => currentFolder,
});
window.addEventListener("pagehide", () => productionView.flushSaveView());
window.addEventListener("beforeunload", () => productionView.flushSaveView());

const questsTab = app.querySelector<HTMLButtonElement>("#mode-tab-quests")!;
const productionTab = app.querySelector<HTMLButtonElement>("#mode-tab-production")!;
function setAppMode(mode: "quests" | "production"): void {
  const isQuests = mode === "quests";
  questsTab.classList.toggle("active", isQuests);
  questsTab.setAttribute("aria-selected", String(isQuests));
  productionTab.classList.toggle("active", !isQuests);
  productionTab.setAttribute("aria-selected", String(!isQuests));
  questsPane.hidden = !isQuests;
  productionPane.hidden = isQuests;
  productionView.setActive(!isQuests);
}
questsTab.addEventListener("click", () => setAppMode("quests"));
productionTab.addEventListener("click", () => setAppMode("production"));

const settings = loadSettings();

const canvas = new QuestCanvasView(questsPane, {
  onOpenFolder: () => void openFolderDialog(),
  onReload: () =>
    requestReloadOrOpen(() => void reloadFolder(currentFolder, { preserveView: true })),
  onSave: () => void saveAll(),
  onAddQuest: () => openAddQuestDialog(),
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
try {
  void getCurrentWindow()
    .onCloseRequested(() => {
      canvas.flushViewChange();
      productionView.flushSaveView();
    })
    .catch(() => {});
} catch {
  // Event API unavailable (e.g. mocked environment)
}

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
  () => allQuests(),
  () => avatars,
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
