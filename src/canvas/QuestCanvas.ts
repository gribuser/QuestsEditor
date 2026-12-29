import * as dagreModule from "dagre";
import { cjsDefault } from "../lib/cjsInterop";
import { DETAILS_PANEL_ZOOM, type CanvasSavedView } from "../settings";
import { triggerStyleFor } from "../model/triggerStyles";
import type { QuestTriggerInfo } from "../lua/types";
import { type QuestCardModel, type QuestGraphModel } from "../model/questGraph";

const { graphlib, layout } = cjsDefault(dagreModule);

interface CardBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

const CARD_WIDTH = 290;

export const TAB_WIDTH = 16;
export const TAB_HEIGHT = 14;
export const TAB_VGAP = 2;
export const TAB_TOP_OFFSET = 6;
export const TAB_BOTTOM_OFFSET = 6;
export const TAB_LEFT = -TAB_WIDTH;
export const TAB_RIGHT = 290; // CARD_WIDTH: right protruding tabs start flush at card's right border

export interface TriggerTabPlacement {
  info: QuestTriggerInfo;
  left: number;
  top: number;
  centerOffsetY: number;
}

function stripHeightFor(count: number): number {
  return count > 0 ? count * TAB_HEIGHT + (count - 1) * TAB_VGAP : 0;
}

export function computeCardTabLayout(
  node: QuestCardModel,
): { height: number; items: TriggerTabPlacement[] } {
  const approxCharsPerLine = 36;
  const titleLines = node.title ? Math.max(1, Math.ceil(node.title.length / approxCharsPerLine)) : 1;
  const replicaCount = node.replicas.length;
  const replicaAreaH = replicaCount === 0 ? 22 : Math.min(replicaCount * 17 + 8, 156);
  const bodyH = 16 + 20 + 6 + titleLines * 18 + 8 + replicaAreaH + 12;

  const startedStripH = stripHeightFor(node.startedTriggers.length);
  const progressStripH = stripHeightFor(node.progressTriggers.length);
  const startedNeeded = startedStripH > 0 ? TAB_TOP_OFFSET + startedStripH + 8 : 0;
  const progressNeeded = progressStripH > 0 ? progressStripH + TAB_BOTTOM_OFFSET + 16 : 0;
  const height = Math.max(bodyH, startedNeeded, progressNeeded);

  const items: TriggerTabPlacement[] = [];
  for (let i = 0; i < node.startedTriggers.length; i++) {
    const info = node.startedTriggers[i];
    const top = TAB_TOP_OFFSET + i * (TAB_HEIGHT + TAB_VGAP);
    items.push({ info, left: TAB_LEFT, top, centerOffsetY: top + TAB_HEIGHT / 2 });
  }

  if (progressStripH > 0) {
    const startY = height - TAB_BOTTOM_OFFSET - progressStripH;
    for (let j = 0; j < node.progressTriggers.length; j++) {
      const info = node.progressTriggers[j];
      const top = startY + j * (TAB_HEIGHT + TAB_VGAP);
      items.push({ info, left: TAB_RIGHT, top, centerOffsetY: top + TAB_HEIGHT / 2 });
    }
  }

  return { height, items };
}

function cardHeightForNode(node: QuestCardModel): number {
  return computeCardTabLayout(node).height;
}

export class QuestCanvasView {
  private readonly viewport: HTMLDivElement;
  private readonly world: HTMLDivElement;
  private readonly svg: SVGSVGElement;
  private readonly cardsLayer: HTMLDivElement;
  private readonly detailsPanel: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly saveBtn: HTMLButtonElement;
  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;

  private graph: QuestGraphModel = { nodes: [], edges: [], missingTargets: [] };
  private boxes = new Map<string, CardBox>();
  private cardEls = new Map<string, HTMLDivElement>();
  private edgeEls = new Map<string, SVGGElement>();
  private dirtyIds = new Set<string>();
  private missingLocLabels = new Map<string, string[]>();
  private questErrorReasons = new Map<string, string[]>();
  private startedGpTabOffsets = new Map<string, number>();

  private zoom = 1;
  private panX = 40;
  private panY = 40;
  private selectedId: string | null = null;
  private lockedIds = new Set<string>();

  constructor(
    private readonly container: HTMLElement,
    private readonly callbacks: {
      onOpenFolder: () => void;
      onReload: () => void;
      onSave: () => void;
      onSelectQuest: (id: string | null) => void;
      onTriggerTabClick?: (args: { questId: string; section: "StartedOn" | "ProgressOn"; eventName: string }) => void;
      onUndo?: () => void;
      onRedo?: () => void;
      onDetailsWidthChange?: (widthPx: number) => void;
      onViewChange?: (view: CanvasSavedView) => void;
      onAddQuest?: () => void;
    },
  ) {
    this.container.innerHTML = `
      <div class="toolbar">
        <button id="open-folder-btn" class="icon-btn" type="button" title="Open Content folder" aria-label="Open Content folder">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v2H3V7z"></path>
            <path d="M2 11h19l-2 8H4l-2-8z" fill="currentColor" fill-opacity="0.15"></path>
          </svg>
        </button>
        <button id="reload-btn" class="icon-btn" type="button" title="Reload" aria-label="Reload">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 12a9 9 0 1 1-2.64-6.36"></path>
            <polyline points="21 3 21 9 15 9"></polyline>
          </svg>
        </button>
        <button id="save-btn" class="icon-btn" type="button" title="Save" aria-label="Save">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M5 3h12l4 4v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"></path>
            <path d="M7 3v6h9V3"></path>
            <rect x="7" y="14" width="10" height="7"></rect>
          </svg>
        </button>
        <button id="add-quest-btn" class="add-quest-btn" type="button" title="Add quest" aria-label="Add quest">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 5v14M5 12h14"></path>
          </svg>
          <span>Add quest</span>
        </button>
        <span class="toolbar-divider"></span>
        <button id="undo-btn" class="icon-btn" type="button" title="Undo (Ctrl+Z)" aria-label="Undo" disabled>
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9 14 4 9l5-5"></path>
            <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11"></path>
          </svg>
        </button>
        <button id="redo-btn" class="icon-btn" type="button" title="Redo (Ctrl+Y)" aria-label="Redo" disabled>
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="m15 14 5-5-5-5"></path>
            <path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5 5.5 5.5 0 0 0 9.5 20H13"></path>
          </svg>
        </button>
        <span class="toolbar-divider"></span>
        <button id="layout-btn" type="button" title="Re-run automatic layered layout">Auto layout</button>
        <button id="fit-btn" type="button" title="Fit graph into window">Fit</button>
        <span id="status-label"></span>
      </div>
      <div class="workbench">
        <div class="canvas-viewport" id="canvas-viewport">
          <div class="canvas-world" id="canvas-world">
            <svg class="edges-svg" id="edges-svg"></svg>
            <div class="cards-layer" id="cards-layer"></div>
          </div>
        </div>
        <div class="details-splitter" id="details-splitter" title="Drag to resize details panel"></div>
        <aside class="details-panel" id="details-panel"></aside>
      </div>
    `;

    this.viewport = this.container.querySelector("#canvas-viewport")!;
    this.world = this.container.querySelector("#canvas-world")!;
    this.svg = this.container.querySelector("#edges-svg")!;
    this.cardsLayer = this.container.querySelector("#cards-layer")!;
    this.detailsPanel = this.container.querySelector("#details-panel")!;
    this.statusEl = this.container.querySelector("#status-label")!;
    this.saveBtn = this.container.querySelector("#save-btn")!;
    this.undoBtn = this.container.querySelector("#undo-btn")!;
    this.redoBtn = this.container.querySelector("#redo-btn")!;

    (this.container.querySelector("#open-folder-btn") as HTMLButtonElement).onclick = () => {
      this.callbacks.onOpenFolder();
    };
    (this.container.querySelector("#reload-btn") as HTMLButtonElement).onclick = () => {
      this.callbacks.onReload();
    };
    this.saveBtn.onclick = () => {
      this.callbacks.onSave();
    };
    this.undoBtn.onclick = () => {
      this.callbacks.onUndo?.();
    };
    this.redoBtn.onclick = () => {
      this.callbacks.onRedo?.();
    };
    (this.container.querySelector("#layout-btn") as HTMLButtonElement).onclick = () => {
      this.runAutoLayout();
      this.render();
      this.fitToView();
      this.scheduleViewChangeSave();
    };
    (this.container.querySelector("#fit-btn") as HTMLButtonElement).onclick = () => {
      this.fitToView();
      this.scheduleViewChangeSave();
    };
    (this.container.querySelector("#add-quest-btn") as HTMLButtonElement).onclick = () => {
      this.callbacks.onAddQuest?.();
    };

    this.bindViewportInteractions();
    this.bindDetailsSplitter();
  }

  private currentDetailsWidth = 615;

  setDetailsPanelWidth(visualWidthPx: number): void {
    this.currentDetailsWidth = visualWidthPx;
    this.detailsPanel.style.zoom = String(DETAILS_PANEL_ZOOM);
    this.detailsPanel.style.width = `${Math.round(visualWidthPx / DETAILS_PANEL_ZOOM)}px`;
  }

  private bindDetailsSplitter(): void {
    const splitter = this.container.querySelector<HTMLElement>("#details-splitter")!;
    splitter.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) {
        return;
      }
      e.preventDefault();
      splitter.setPointerCapture(e.pointerId);
      splitter.classList.add("dragging");

      const startX = e.clientX;
      const startWidth = this.currentDetailsWidth;
      let latestWidth = startWidth;

      const onMove = (ev: PointerEvent) => {
        const maxWidth = Math.max(360, window.innerWidth - 260);
        latestWidth = Math.max(300, Math.min(maxWidth, startWidth - (ev.clientX - startX)));
        this.setDetailsPanelWidth(latestWidth);
      };
      const onUp = (ev: PointerEvent) => {
        splitter.releasePointerCapture(ev.pointerId);
        splitter.classList.remove("dragging");
        splitter.removeEventListener("pointermove", onMove);
        splitter.removeEventListener("pointerup", onUp);
        this.callbacks.onDetailsWidthChange?.(latestWidth);
      };
      splitter.addEventListener("pointermove", onMove);
      splitter.addEventListener("pointerup", onUp);
    });
  }

  getDetailsElement(): HTMLElement {
    return this.detailsPanel;
  }

  selectQuest(id: string | null): void {
    if (id !== null && (this.lockedIds.has(id) || !this.cardEls.has(id))) {
      return;
    }
    this.selectedId = id;
    this.render();
    this.callbacks.onSelectQuest(this.selectedId);
    this.scheduleViewChangeSave();
  }

  getSelectedId(): string | null {
    return this.selectedId;
  }

  ensureQuestCardVisible(id: string): void {
    const box = this.boxes.get(id);
    if (!box) return;
    const vw = this.viewport.clientWidth || 800;
    const vh = this.viewport.clientHeight || 600;
    const pad = 60;
    let changed = false;
    const sx0 = this.panX + box.x * this.zoom;
    const sy0 = this.panY + box.y * this.zoom;
    const sx1 = sx0 + box.width * this.zoom;
    const sy1 = sy0 + box.height * this.zoom;
    if (sx0 < pad) {
      this.panX += pad - sx0;
      changed = true;
    } else if (sx1 > vw - pad) {
      this.panX -= Math.min(sx1 - (vw - pad), sx0 - pad);
      changed = true;
    }
    if (sy0 < pad) {
      this.panY += pad - sy0;
      changed = true;
    } else if (sy1 > vh - pad) {
      this.panY -= Math.min(sy1 - (vh - pad), sy0 - pad);
      changed = true;
    }
    if (changed) {
      this.render();
      this.scheduleViewChangeSave();
    }
  }

  deselect(): void {
    this.selectedId = null;
    this.render();
    this.callbacks.onSelectQuest(null);
    this.scheduleViewChangeSave();
  }

  getSavedView(): CanvasSavedView {
    const positions: Record<string, { x: number; y: number }> = {};
    for (const [id, b] of this.boxes) {
      positions[id] = { x: b.x, y: b.y };
    }
    return {
      positions,
      panX: this.panX,
      panY: this.panY,
      zoom: this.zoom,
      selectedId: this.selectedId,
    };
  }

  flushViewChange(): void {
    if (this.viewSaveTimer !== null) {
      window.clearTimeout(this.viewSaveTimer);
      this.viewSaveTimer = null;
    }
    if (this.graph.nodes.length > 0) {
      this.callbacks.onViewChange?.(this.getSavedView());
    }
  }

  private viewSaveTimer: number | null = null;

  private scheduleViewChangeSave(): void {
    if (this.viewSaveTimer !== null) {
      window.clearTimeout(this.viewSaveTimer);
    }
    this.viewSaveTimer = window.setTimeout(() => {
      this.viewSaveTimer = null;
      if (this.graph.nodes.length > 0) {
        this.callbacks.onViewChange?.(this.getSavedView());
      }
    }, 200);
  }

  setStatus(text: string, isError = false): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle("error", isError);
  }

  setUndoRedoState(canUndo: boolean, canRedo: boolean): void {
    this.undoBtn.disabled = !canUndo;
    this.redoBtn.disabled = !canRedo;
  }

  setQuestErrors(errorsByQuest: ReadonlyMap<string, readonly string[]>): void {
    this.questErrorReasons = new Map();
    for (const [id, reasons] of errorsByQuest) {
      this.questErrorReasons.set(id, [...reasons]);
    }
    for (const [id, el] of this.cardEls) {
      this.applyQuestErrors(el, id);
    }
  }

  private applyQuestErrors(el: HTMLElement, id: string): void {
    const box = el.querySelector(".card-error-stars") as HTMLElement | null;
    if (!box) return;
    const reasons = this.questErrorReasons.get(id) ?? [];
    box.innerHTML = "";
    if (reasons.length === 0) {
      box.style.display = "none";
      return;
    }
    box.style.display = "flex";
    for (const reason of reasons) {
      const star = document.createElement("span");
      star.className = "quest-error-star";
      star.textContent = "*";
      star.title = reason;
      box.appendChild(star);
    }
  }

  setMissingLocalizations(missing: ReadonlyMap<string, readonly string[]>): void {
    this.missingLocLabels = new Map();
    for (const [id, labels] of missing) {
      this.missingLocLabels.set(id, [...labels]);
    }
    for (const [id, el] of this.cardEls) {
      this.applyLocMissing(el, id);
    }
  }

  private applyLocMissing(el: HTMLElement, id: string): void {
    const box = el.querySelector(".card-loc-missing") as HTMLElement | null;
    if (!box) return;
    const labels = this.missingLocLabels.get(id) ?? [];
    box.innerHTML = "";
    if (labels.length === 0) {
      box.style.display = "none";
      box.title = "";
      return;
    }
    box.style.display = "flex";
    box.title = "Missing localization text: " + labels.join(", ");
    for (const label of labels) {
      const span = document.createElement("span");
      span.className = "loc-missing-badge";
      span.textContent = label;
      box.appendChild(span);
    }
  }

  setDirtyQuests(ids: Set<string>): void {
    this.dirtyIds = new Set(ids);
    for (const [id, el] of this.cardEls) {
      const dirty = this.dirtyIds.has(id);
      el.classList.toggle("dirty", dirty);
      const badge = el.querySelector(".dirty-badge") as HTMLElement | null;
      if (badge) {
        badge.style.display = dirty ? "block" : "none";
      }
    }
    this.saveBtn.classList.toggle("has-changes", ids.size > 0);
    this.saveBtn.title =
      ids.size > 0
        ? `Save (${ids.size} quest${ids.size === 1 ? "" : "s"} with unsaved changes)`
        : "Save";
  }

  private fillReplicaList(el: HTMLElement, replicas: string[]): void {
    const box = el.querySelector(".card-replicas") as HTMLElement | null;
    if (!box) return;
    box.innerHTML = "";
    box.onwheel = null;
    if (replicas.length === 0) {
      const empty = document.createElement("div");
      empty.className = "card-replica-empty";
      empty.textContent = "(no replicas)";
      box.appendChild(empty);
      return;
    }
    for (const line of replicas) {
      const d = document.createElement("div");
      d.className = "card-replica";
      d.textContent = line;
      d.title = line;
      box.appendChild(d);
    }
  }

  updateCardReplicas(id: string, replicas: string[]): void {
    const el = this.cardEls.get(id);
    if (el) {
      this.fillReplicaList(el, replicas);
    }
  }

  updateCardTitle(id: string, title: string | null, fallbackToken: string | null): void {
    const el = this.cardEls.get(id);
    if (!el) {
      return;
    }
    const titleEl = el.querySelector(".card-title") as HTMLElement | null;
    if (!titleEl) {
      return;
    }
    const text = title ?? fallbackToken ?? "(no title)";
    titleEl.textContent = text;
    titleEl.classList.toggle("fallback", !title);
  }

  setGraph(
    graph: QuestGraphModel,
    options?: { preserveView?: boolean; preservePositions?: boolean; savedView?: CanvasSavedView | null },
  ): void {
    const prevBoxes = this.boxes;
    this.graph = graph;
    this.lockedIds = new Set(graph.nodes.filter((n) => n.isRoot).map((n) => n.id));

    if (options?.savedView) {
      const sid = options.savedView.selectedId;
      this.selectedId = sid && graph.nodes.some((n) => n.id === sid && !n.isRoot) ? sid : null;
    } else if (!options?.preserveView) {
      this.selectedId = null;
    } else if (this.selectedId && (!graph.nodes.some((n) => n.id === this.selectedId) || this.lockedIds.has(this.selectedId))) {
      this.selectedId = null;
    }

    this.cardEls.clear();
    this.edgeEls.clear();
    this.startedGpTabOffsets.clear();
    this.cardsLayer.innerHTML = "";
    this.svg.innerHTML = `
      <defs>
        <marker id="arrowhead" viewBox="0 -5 10 10" refX="9" refY="0" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0,-5L10,0L0,5" class="arrow-fill"></path>
        </marker>
      </defs>
    `;

    for (const node of graph.nodes) {
      const el = document.createElement("div");
      el.className = "quest-card";
      el.dataset.questId = node.id;
      el.style.width = `${CARD_WIDTH}px`;

      const titleText = node.title ?? node.titleToken ?? "(no title)";
      if (node.isRoot) {
        el.classList.add("root-card");
        el.innerHTML = `
          <div class="card-name">${escapeHtml(node.name)}</div>
          <div class="card-root-note">Hardcoded root</div>
        `;
        el.title = "Hardcoded root (GameProgress.Bootstrap) — cannot be selected or edited";
      } else {
        el.innerHTML = `
          <span class="dirty-badge" title="Unsaved changes">*</span>
          <div class="card-name">${escapeHtml(node.name)}</div>
          <div class="card-title ${node.title ? "" : "fallback"}">${escapeHtml(titleText)}</div>
          <div class="card-replicas"></div>
          <div class="card-bottom-marks">
            <div class="card-error-stars"></div>
            <div class="card-loc-missing"></div>
          </div>
        `;
        this.fillReplicaList(el, node.replicas);
        this.applyLocMissing(el, node.id);
        this.applyQuestErrors(el, node.id);
        el.title = `${node.sourcePath}\nTitle token: ${node.titleToken ?? "none"}`;
      }

      const { items } = computeCardTabLayout(node);
      for (const placement of items) {
        const st = triggerStyleFor(placement.info.eventName);
        const tab = document.createElement("div");
        tab.className = placement.left > 0 ? "trigger-tab trigger-tab-right" : "trigger-tab";
        tab.dataset.section = placement.info.section;
        tab.dataset.event = placement.info.eventName;
        tab.style.left = `${placement.left}px`;
        tab.style.top = `${placement.top}px`;
        tab.style.width = `${TAB_WIDTH}px`;
        tab.style.height = `${TAB_HEIGHT}px`;
        tab.style.backgroundColor = st.color;
        tab.style.color = st.textColor;
        tab.textContent = st.letter;
        tab.title = `${placement.info.section}: ${placement.info.eventName}`;

        tab.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
        });
        tab.addEventListener("click", (e) => {
          e.stopPropagation();
          this.selectQuest(node.id);
          this.callbacks.onTriggerTabClick?.({
            questId: node.id,
            section: placement.info.section,
            eventName: placement.info.eventName,
          });
        });

        el.appendChild(tab);

        if (placement.info.section === "StartedOn" && placement.info.eventName === "GameProgress" && !this.startedGpTabOffsets.has(node.id)) {
          this.startedGpTabOffsets.set(node.id, placement.centerOffsetY);
        }
      }

      el.addEventListener("pointerdown", (e) => this.startCardDrag(e, node.id));

      this.cardsLayer.appendChild(el);
      this.cardEls.set(node.id, el);
    }

    const edgesGroup = document.createElementNS("http://www.w3.org/2000/svg", "g");
    edgesGroup.setAttribute("id", "edges-group");
    this.svg.appendChild(edgesGroup);

    for (const edge of graph.edges) {
      const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
      g.setAttribute("class", "edge-group");
      g.innerHTML = `
        <path class="edge-path" marker-end="url(#arrowhead)"></path>
        <g class="edge-label-group">
          <rect class="edge-label-bg" rx="4" ry="4" height="20"></rect>
          <text class="edge-label" text-anchor="middle"></text>
        </g>
      `;
      const text = g.querySelector("text")!;
      text.textContent = edge.label;
      edgesGroup.appendChild(g);
      this.edgeEls.set(edge.id, g);
    }

    this.boxes = new Map();
    if (options?.savedView) {
      const pos = options.savedView.positions;
      for (const node of this.graph.nodes) {
        const p = pos[node.id];
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
          this.boxes.set(node.id, {
            x: p.x,
            y: p.y,
            width: CARD_WIDTH,
            height: cardHeightForNode(node),
          });
        }
      }
      this.panX = options.savedView.panX;
      this.panY = options.savedView.panY;
      this.zoom = Math.max(0.15, Math.min(2.5, options.savedView.zoom));
    } else if (options?.preservePositions && prevBoxes.size > 0) {
      for (const node of this.graph.nodes) {
        const prev = prevBoxes.get(node.id);
        if (prev) {
          this.boxes.set(node.id, {
            x: prev.x,
            y: prev.y,
            width: prev.width,
            height: cardHeightForNode(node),
          });
        }
      }
    }
    if (this.boxes.size < this.graph.nodes.length) {
      const remaining = new Set(this.graph.nodes.filter((n) => !this.boxes.has(n.id)).map((n) => n.id));
      this.runAutoLayoutForMissing(remaining);
    }

    this.render();
    if (options?.savedView) {
      this.scheduleViewChangeSave();
    } else if (!options?.preserveView) {
      requestAnimationFrame(() => {
        this.fitToView();
        this.scheduleViewChangeSave();
      });
    }
  }

  private runAutoLayoutForMissing(onlyIds?: Set<string>): void {
    const g = new graphlib.Graph();
    g.setGraph({ rankdir: "LR", nodesep: 32, ranksep: 95, marginx: 50, marginy: 50, ranker: "network-simplex" });
    g.setDefaultEdgeLabel(() => ({}));

    for (const node of this.graph.nodes) {
      if (onlyIds && !onlyIds.has(node.id)) {
        continue;
      }
      const h = cardHeightForNode(node);
      g.setNode(node.id, { width: CARD_WIDTH, height: h });
    }
    for (const edge of this.graph.edges) {
      if (onlyIds && (!onlyIds.has(edge.from) || !onlyIds.has(edge.to))) {
        continue;
      }
      g.setEdge(edge.from, edge.to);
    }
    layout(g);

    for (const node of this.graph.nodes) {
      if (onlyIds && !onlyIds.has(node.id)) {
        continue;
      }
      const n = g.node(node.id);
      if (n) {
        this.boxes.set(node.id, { x: n.x - n.width / 2, y: n.y - n.height / 2, width: n.width, height: n.height });
      }
    }
  }

  private runAutoLayout(): void {
    this.boxes.clear();
    this.runAutoLayoutForMissing();
  }

  private render(): void {
    this.world.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom})`;

    for (const [id, el] of this.cardEls) {
      const box = this.boxes.get(id);
      if (!box) {
        continue;
      }
      el.style.left = `${box.x}px`;
      el.style.top = `${box.y}px`;
      el.style.height = `${box.height}px`;
      const dirty = this.dirtyIds.has(id);
      el.classList.toggle("dirty", dirty);
      const badge = el.querySelector(".dirty-badge") as HTMLElement | null;
      if (badge) {
        badge.style.display = dirty ? "block" : "none";
      }
      el.classList.toggle("selected", this.selectedId === id);
      const connected =
        this.selectedId !== null &&
        this.graph.edges.some(
          (e) => (e.from === this.selectedId && e.to === id) || (e.to === this.selectedId && e.from === id),
        );
      el.classList.toggle("connected", connected);
      const dimmed = this.selectedId !== null && this.selectedId !== id && !connected && !dirty;
      el.classList.toggle("dimmed", dimmed);
    }

    for (const edge of this.graph.edges) {
      const s = this.boxes.get(edge.from);
      const t = this.boxes.get(edge.to);
      const g = this.edgeEls.get(edge.id);
      if (!s || !t || !g) {
        continue;
      }
      const path = g.querySelector("path")!;
      const rect = g.querySelector("rect")!;
      const text = g.querySelector("text")!;

      const sx = s.x + s.width;
      const sy = s.y + s.height / 2;
      const gpOffset = this.startedGpTabOffsets.get(edge.to);
      const tx = gpOffset !== undefined ? t.x + TAB_LEFT : t.x;
      const ty = gpOffset !== undefined ? t.y + gpOffset : t.y + t.height / 2;
      const dx = Math.max(45, Math.abs(tx - sx) * 0.5);
      const c1x = sx + dx;
      const c2x = tx - dx;

      path.setAttribute("d", `M ${sx} ${sy} C ${c1x} ${sy}, ${c2x} ${ty}, ${tx} ${ty}`);

      const labelGroup = g.querySelector<SVGGElement>(".edge-label-group")!;
      if (!edge.label) {
        labelGroup.style.display = "none";
      } else {
        labelGroup.style.display = "";
        const mx = (sx + tx) / 2;
        const my = (sy + ty) / 2;
        const label = edge.label;
        const w = Math.max(26, label.length * 8 + 12);
        rect.setAttribute("x", String(mx - w / 2));
        rect.setAttribute("y", String(my - 24));
        rect.setAttribute("width", String(w));
        text.setAttribute("x", String(mx));
        text.setAttribute("y", String(my - 9));
      }

      const highlighted =
        this.selectedId !== null && (edge.from === this.selectedId || edge.to === this.selectedId);
      g.classList.toggle("highlighted", highlighted);
      g.classList.toggle("dimmed", this.selectedId !== null && !highlighted);
    }

    const linkCount = this.graph.edges.length;
    this.setStatus(
      `${this.graph.nodes.length} quests, ${linkCount} links` +
        (this.graph.missingTargets.length > 0
          ? `, ${this.graph.missingTargets.length} unresolved: ${this.graph.missingTargets
              .map((m) => m.target)
              .join(", ")}`
          : ""),
    );
  }

  private fitToView(): void {
    if (this.boxes.size === 0) {
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const b of this.boxes.values()) {
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.width);
      maxY = Math.max(maxY, b.y + b.height);
    }
    const vw = this.viewport.clientWidth || 800;
    const vh = this.viewport.clientHeight || 600;
    const pad = 60;
    const scale = Math.min((vw - pad * 2) / (maxX - minX), (vh - pad * 2) / (maxY - minY), 1.2);
    this.zoom = Math.max(0.15, Math.min(scale, 2.5));
    this.panX = (vw - (maxX - minX) * this.zoom) / 2 - minX * this.zoom;
    this.panY = (vh - (maxY - minY) * this.zoom) / 2 - minY * this.zoom;
    this.render();
  }

  private bindViewportInteractions(): void {
    this.viewport.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const rect = this.viewport.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const factor = Math.exp(-e.deltaY * 0.0015);
        const nextZoom = Math.max(0.15, Math.min(2.5, this.zoom * factor));
        this.panX = mx - ((mx - this.panX) / this.zoom) * nextZoom;
        this.panY = my - ((my - this.panY) / this.zoom) * nextZoom;
        this.zoom = nextZoom;
        this.render();
        this.scheduleViewChangeSave();
      },
      { passive: false },
    );

    this.viewport.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) {
        return;
      }
      const startX = e.clientX;
      const startY = e.clientY;
      const startPanX = this.panX;
      const startPanY = this.panY;
      this.viewport.setPointerCapture(e.pointerId);
      this.viewport.classList.add("panning");

      const onMove = (ev: PointerEvent) => {
        this.panX = startPanX + (ev.clientX - startX);
        this.panY = startPanY + (ev.clientY - startY);
        this.render();
      };
      const onUp = (ev: PointerEvent) => {
        this.viewport.releasePointerCapture(ev.pointerId);
        this.viewport.classList.remove("panning");
        this.viewport.removeEventListener("pointermove", onMove);
        this.viewport.removeEventListener("pointerup", onUp);
        this.scheduleViewChangeSave();
      };
      this.viewport.addEventListener("pointermove", onMove);
      this.viewport.addEventListener("pointerup", onUp);
    });

    this.viewport.addEventListener("dblclick", (e) => {
      if (e.target === this.viewport || e.target === this.svg || e.target === this.world) {
        this.deselect();
      }
    });
  }

  private startCardDrag(e: PointerEvent, id: string): void {
    if (e.button !== 0 || this.lockedIds.has(id)) {
      return;
    }
    e.stopPropagation();
    const cardEl = e.currentTarget as HTMLElement;
    cardEl.setPointerCapture(e.pointerId);

    const startX = e.clientX;
    const startY = e.clientY;
    const box = this.boxes.get(id)!;
    const origX = box.x;
    const origY = box.y;
    let moved = false;

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / this.zoom;
      const dy = (ev.clientY - startY) / this.zoom;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
        moved = true;
      }
      box.x = origX + dx;
      box.y = origY + dy;
      this.render();
    };
    const onUp = (ev: PointerEvent) => {
      cardEl.releasePointerCapture(ev.pointerId);
      cardEl.removeEventListener("pointermove", onMove);
      cardEl.removeEventListener("pointerup", onUp);
      if (!moved) {
        this.selectedId = this.selectedId === id ? null : id;
        this.render();
        this.callbacks.onSelectQuest(this.selectedId);
      }
      this.scheduleViewChangeSave();
    };
    cardEl.addEventListener("pointermove", onMove);
    cardEl.addEventListener("pointerup", onUp);
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
