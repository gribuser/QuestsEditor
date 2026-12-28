import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { loadQuestSourcesFromTauri, type LoadedQuestData } from "./data/loadSources";
import { buildQuestGraph } from "./model/questGraph";
import { DraftSession } from "./model/draftStore";
import type { QuestDefinition } from "./lua/types";
import { QuestCanvasView } from "./canvas/QuestCanvas";
import { DetailsPanelView } from "./ui/DetailsPanel";
import { showConfirmModal, showMessageModal } from "./ui/modal";
import { loadSettings, saveSettings } from "./settings";

const DEFAULT_FOLDER = "C:\\Work\\Primitive\\Content\\Lua\\200_GameProgress";
const STORAGE_KEY = "questseditor.lastFolder";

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

function refreshDirtyUi(): void {
  const dirty = session.dirtyQuestIds(quests);
  canvas.setDirtyQuests(dirty);
  void updateWindowTitle(currentFolder, dirty.size > 0);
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
    if (!options?.keepDirty) {
      session = new DraftSession(loaded.csvTexts);
    }

    const graph = buildQuestGraph(quests, loaded.csvTexts);
    lastEdgeCount = graph.edges.length;
    canvas.setGraph(graph, {
      preserveView: options?.preserveView,
      preservePositions: options?.preserveView,
    });
    currentFolder = folder;
    localStorage.setItem(STORAGE_KEY, currentFolder);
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
      title: "Open quests folder",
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
    const count = await invoke<number>("write_files", { writes: plan.writes });
    await reloadFolder(currentFolder, { preserveView: true });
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
  onDetailsWidthChange: (widthPx) => {
    settings.detailsPanelWidth = widthPx;
    saveSettings(settings);
  },
});
canvas.setDetailsPanelWidth(settings.detailsPanelWidth);

const details = new DetailsPanelView(
  canvas.getDetailsElement(),
  () => session,
  () => {
    refreshDirtyUi();
    const selected = findQuestById(canvas.getSelectedId());
    if (selected) {
      const token = session.getTitleTokenDraft(selected).trim();
      const titleText = token ? session.getCsvText(token) : null;
      canvas.updateCardTitle(selected.id, titleText, token || selected.titleToken);
    }
  },
  () => quests,
);

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !document.querySelector(".modal-backdrop") && canvas.getSelectedId()) {
    canvas.deselect();
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    void saveAll();
  }
});

void reloadFolder(currentFolder);
