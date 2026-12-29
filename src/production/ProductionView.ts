import * as dagreModule from "dagre";
import { cjsDefault } from "../lib/cjsInterop";
import { loadProductionFilesFromTauri } from "../data/loadProduction";
import { buildProductionGraph, parseProductionItems, type ProductionGraphModel, type ProductionItem } from "./parseProduction";
import {
  itemBorderColorForClass,
  PRODUCTION_CLASS_COLORS,
  PRODUCTION_COST_LINK_COLOR,
  PRODUCTION_OUTPUT_LINK_COLOR,
} from "./itemTypeStyles";

const { graphlib, layout } = cjsDefault(dagreModule);

const CARD_W = 214;
const CARD_H = 92;
const STORAGE_KEY = "questseditor.productionView.v1";

interface ProdBox {
  x: number;
  y: number;
}

interface SavedProdState {
  positions: Record<string, { x: number; y: number }>;
  panX: number;
  panY: number;
  zoom: number;
  detailsWidth: number;
  selectedId: string | null;
}

export interface ProductionViewCallbacks {
  getContentFolder: () => string;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export class ProductionView {
  private readonly viewport: HTMLDivElement;
  private readonly world: HTMLDivElement;
  private readonly edgesGroup: SVGGElement;
  private readonly cardsLayer: HTMLDivElement;
  private readonly detailsEl: HTMLElement;
  private readonly statusEl: HTMLSpanElement;
  private readonly filterInput: HTMLInputElement;
  private readonly legendEl: HTMLElement;

  private graph: ProductionGraphModel = { nodes: [], edges: [], unresolvedCount: 0 };
  private itemByName = new Map<string, ProductionItem>();
  private boxes = new Map<string, ProdBox>();
  private cardEls = new Map<string, HTMLDivElement>();
  private edgeEls = new Map<string, { group: SVGGElement; visible: SVGPathElement }>();
  private edgeOffsets = new Map<string, number>();

  private loadedFolder: string | null = null;
  private loadedOnce = false;
  private loading = false;
  private parseErrors: string[] = [];

  private zoom = 1;
  private panX = 40;
  private panY = 40;
  private selectedName: string | null = null;
  private detailsWidth = 380;
  private filterQuery = "";

  private saveTimer: number | null = null;

  constructor(
    private readonly container: HTMLElement,
    private readonly callbacks: ProductionViewCallbacks,
  ) {
    container.innerHTML = `
      <div class="toolbar prod-toolbar">
        <button class="icon-btn prod-reload-btn" type="button" title="Reload production Lua files" aria-label="Reload production">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 12a9 9 0 1 1-2.64-6.36"></path>
            <polyline points="21 3 21 9 15 9"></polyline>
          </svg>
        </button>
        <span class="toolbar-divider"></span>
        <button class="prod-layout-btn" type="button" title="Auto layout: craft tree on the right, unconnected cards in a table on the left">Auto layout</button>
        <button class="prod-fit-btn" type="button" title="Fit graph into window">Fit</button>
        <span class="toolbar-divider"></span>
        <input type="text" class="text-input prod-filter-input" placeholder="Filter by name, ID or type..." spellcheck="false" />
        <span class="prod-status"></span>
      </div>
      <div class="prod-legend"></div>
      <div class="workbench">
        <div class="canvas-viewport prod-viewport">
          <div class="canvas-world prod-world">
            <svg class="edges-svg prod-edges-svg">
              <defs>
                <marker id="prod-arrow-cost" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="${PRODUCTION_COST_LINK_COLOR}"></path>
                </marker>
                <marker id="prod-arrow-output" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="${PRODUCTION_OUTPUT_LINK_COLOR}"></path>
                </marker>
              </defs>
              <g class="prod-edges-group"></g>
            </svg>
            <div class="cards-layer prod-cards-layer"></div>
          </div>
        </div>
        <div class="details-splitter prod-splitter" title="Drag to resize details panel"></div>
        <aside class="prod-details-panel"></aside>
      </div>
    `;

    this.viewport = container.querySelector(".prod-viewport")!;
    this.world = container.querySelector(".prod-world")!;
    this.edgesGroup = container.querySelector(".prod-edges-group")!;
    this.cardsLayer = container.querySelector(".prod-cards-layer")!;
    this.detailsEl = container.querySelector(".prod-details-panel")!;
    this.statusEl = container.querySelector(".prod-status")!;
    this.filterInput = container.querySelector(".prod-filter-input")!;
    this.legendEl = container.querySelector(".prod-legend")!;

    this.renderLegend();
    this.detailsEl.style.width = `${this.detailsWidth}px`;

    (container.querySelector(".prod-reload-btn") as HTMLButtonElement).onclick = () => void this.reloadFromDisk();
    (container.querySelector(".prod-layout-btn") as HTMLButtonElement).onclick = () => {
      this.boxes.clear();
      this.runDagreLayout();
      this.positionDom();
      this.fitToView();
      this.scheduleSaveView();
    };
    (container.querySelector(".prod-fit-btn") as HTMLButtonElement).onclick = () => {
      this.fitToView();
      this.scheduleSaveView();
    };

    this.filterInput.addEventListener("input", () => {
      this.filterQuery = this.filterInput.value.trim().toLowerCase();
      this.applyFilter();
    });

    this.bindViewportInteractions();
    this.bindSplitter();

    window.addEventListener("keydown", (e) => {
      if (!this.isVisible() || document.querySelector(".modal-backdrop")) return;
      if (e.key === "Escape" && this.selectedName !== null) {
        this.selectItem(null);
      }
    });
    window.addEventListener("pagehide", () => this.flushSaveView());
    window.addEventListener("beforeunload", () => this.flushSaveView());
  }

  setActive(active: boolean): void {
    if (active) {
      void this.ensureLoaded();
    }
  }

  private isVisible(): boolean {
    return !this.container.closest("[hidden]") && this.container.offsetParent !== null;
  }

  async ensureLoaded(): Promise<void> {
    const folder = this.callbacks.getContentFolder();
    if (this.loading) return;
    if (this.loadedOnce && this.loadedFolder === folder) return;
    await this.load(folder, false);
  }

  async reloadFromDisk(): Promise<void> {
    if (this.loading) return;
    const folder = this.callbacks.getContentFolder();
    await this.load(folder, true);
  }

  private async load(folder: string, preserveCurrentView: boolean): Promise<void> {
    this.loading = true;
    this.setStatus("Loading production Lua...");
    try {
      const loaded = await loadProductionFilesFromTauri(folder);
      const parsed = parseProductionItems(loaded.files);
      const graph = buildProductionGraph(parsed.items);
      this.parseErrors = parsed.errors;
      this.graph = graph;
      this.itemByName = new Map(graph.nodes.map((it) => [it.name, it]));
      this.loadedFolder = folder;
      this.loadedOnce = true;

      const saved = this.readSavedMap()[this.folderKey(folder)];
      const oldBoxes = preserveCurrentView ? new Map(this.boxes) : null;

      this.boxes = new Map();
      if (oldBoxes) {
        for (const node of graph.nodes) {
          const prev = oldBoxes.get(node.name);
          if (prev) this.boxes.set(node.name, { x: prev.x, y: prev.y });
        }
      } else if (saved && saved.positions) {
        for (const node of graph.nodes) {
          const p = saved.positions[node.name];
          if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
            this.boxes.set(node.name, { x: p.x, y: p.y });
          }
        }
      }

      if (saved && !preserveCurrentView) {
        this.panX = Number.isFinite(saved.panX) ? saved.panX : 40;
        this.panY = Number.isFinite(saved.panY) ? saved.panY : 40;
        this.zoom = Number.isFinite(saved.zoom) && saved.zoom > 0 ? Math.max(0.12, Math.min(2.5, saved.zoom)) : 1;
        if (Number.isFinite(saved.detailsWidth) && saved.detailsWidth >= 260) {
          this.detailsWidth = saved.detailsWidth;
          this.detailsEl.style.width = `${this.detailsWidth}px`;
        }
      }

      const missing = new Set(graph.nodes.filter((n) => !this.boxes.has(n.name)).map((n) => n.name));
      if (missing.size > 0) {
        const isFullLayout = this.boxes.size === 0 || missing.size === graph.nodes.length;
        this.runDagreLayout(isFullLayout ? undefined : missing, this.boxes.size > 0);
      }

      const savedSelected = preserveCurrentView ? this.selectedName : saved?.selectedId ?? null;
      this.selectedName = savedSelected && this.itemByName.has(savedSelected) ? savedSelected : null;

      this.buildGraphDom();
      this.positionDom();
      this.applySelectionStyles();
      this.applyFilter();
      this.renderDetails();

      const costCount = graph.edges.filter((e) => e.kind === "cost").length;
      const outCount = graph.edges.filter((e) => e.kind === "production").length;
      this.setStatus(
        `${graph.nodes.length} items/groups, ${graph.edges.length} links (cost: ${costCount}, production: ${outCount})`,
      );

      if (!preserveCurrentView && (!saved || Object.keys(saved.positions || {}).length === 0)) {
        requestAnimationFrame(() => {
          this.setInitialReadableView();
          this.scheduleSaveView();
        });
      }
    } catch (err) {
      this.setStatus(`Load failed: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      this.loading = false;
    }
  }

  private folderKey(folder: string): string {
    return folder.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  }

  private setStatus(text: string, isError = false): void {
    this.statusEl.textContent = this.parseErrors.length > 0 ? `${text}, ${this.parseErrors.length} parse notes` : text;
    this.statusEl.title = this.parseErrors.slice(0, 30).join("\n") || "";
    this.statusEl.classList.toggle("error", isError || this.parseErrors.length > 0);
  }

  private renderLegend(): void {
    const classLabels: Record<string, string> = {
      TItemsGroup: "Group",
      TBaseResource: "Resource",
      TConstructableItem: "Constructable",
      TMachine: "Machine",
      TUpgradableItem: "Upgradable",
      TIngot: "Ingot",
      TMachineAddon: "Addon",
      TItem: "Item",
    };
    const chips = Object.entries(PRODUCTION_CLASS_COLORS)
      .map(
        ([cls, color]) =>
          `<span class="prod-legend-chip" title="Border color for ${cls}"><span class="prod-legend-swatch" style="border-color:${color}"></span>${classLabels[cls] ?? cls} <span class="prod-legend-cls">(${cls})</span></span>`,
      )
      .join("");
    this.legendEl.innerHTML = `
      ${chips}
      <span class="prod-legend-sep"></span>
      <span class="prod-legend-chip" title="From STDCosts component/group card to item card"><span class="prod-legend-line" style="background:${PRODUCTION_COST_LINK_COLOR}"></span>STDCosts</span>
      <span class="prod-legend-chip" title="From facility card to produced item card (Production / Produces)"><span class="prod-legend-line" style="background:${PRODUCTION_OUTPUT_LINK_COLOR}"></span>Production / Produces</span>
      <span class="prod-legend-sep"></span>
      <span class="prod-legend-chip" title="Yellow square on cards of items requiring Energy or AnyEnergy (not drawn as cards or links)"><span class="prod-legend-sq" style="background:#facc15"></span>Energy / AnyEnergy</span>
      <span class="prod-legend-chip" title="Teal square on cards of items requiring Nanites (Nanites is not drawn as a card or link)"><span class="prod-legend-sq" style="background:#14b8a6"></span>Nanites</span>
    `;
  }

  private dagrePositionsFor(names: Set<string>): Map<string, { x: number; y: number }> {
    const out = new Map<string, { x: number; y: number }>();
    if (names.size === 0) return out;
    const g = new graphlib.Graph();
    g.setGraph({ rankdir: "LR", nodesep: 30, ranksep: 95, marginx: 40, marginy: 40, ranker: "network-simplex" });
    g.setDefaultEdgeLabel(() => ({}));

    for (const name of names) {
      g.setNode(name, { width: CARD_W, height: CARD_H });
    }
    for (const e of this.graph.edges) {
      if (names.has(e.from) && names.has(e.to)) {
        g.setEdge(e.from, e.to);
      }
    }
    layout(g);

    for (const name of names) {
      const gn = g.node(name);
      if (gn) {
        out.set(name, { x: gn.x - gn.width / 2, y: gn.y - gn.height / 2 });
      }
    }
    return out;
  }

  private runDagreLayout(onlyIds?: Set<string>, offsetAfterExisting = false): void {
    const degree = new Map<string, number>();
    for (const e of this.graph.edges) {
      degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
      degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
    }
    const isIso = (name: string) => (degree.get(name) ?? 0) === 0;
    const byNameSort = (a: ProductionItem, b: ProductionItem) => a.name.localeCompare(b.name, undefined, { numeric: true });

    const nodesToLay = this.graph.nodes.filter((n) => !onlyIds || onlyIds.has(n.name));
    const isolates = nodesToLay.filter((n) => isIso(n.name)).sort(byNameSort);
    const connected = new Set(nodesToLay.filter((n) => !isIso(n.name)).map((n) => n.name));

    const gapX = 22;
    const gapY = 16;

    if (!onlyIds) {
      const rawTree = this.dagrePositionsFor(connected);
      let gridRight = 0;
      if (isolates.length > 0) {
        const cols = Math.min(16, Math.max(4, Math.ceil(Math.sqrt(isolates.length * 1.5))));
        isolates.forEach((n, i) => {
          const col = i % cols;
          const row = Math.floor(i / cols);
          this.boxes.set(n.name, { x: 50 + col * (CARD_W + gapX), y: 50 + row * (CARD_H + gapY) });
        });
        gridRight = 50 + cols * (CARD_W + gapX) - gapX;
      }
      if (rawTree.size > 0) {
        let minX = Infinity, minY = Infinity;
        for (const p of rawTree.values()) {
          minX = Math.min(minX, p.x);
          minY = Math.min(minY, p.y);
        }
        const treeOriginX = isolates.length > 0 ? gridRight + 180 : 50;
        for (const [name, p] of rawTree) {
          this.boxes.set(name, { x: p.x - minX + treeOriginX, y: p.y - minY + 50 });
        }
      }
      return;
    }

    let minExistingLeft = Infinity, maxExistingRight = -Infinity;
    for (const [name, box] of this.boxes) {
      if (!onlyIds.has(name)) {
        minExistingLeft = Math.min(minExistingLeft, box.x);
        maxExistingRight = Math.max(maxExistingRight, box.x + CARD_W);
      }
    }
    if (!Number.isFinite(minExistingLeft)) minExistingLeft = 50;
    if (!Number.isFinite(maxExistingRight)) maxExistingRight = 50;

    if (isolates.length > 0) {
      const cols = Math.min(12, Math.max(3, Math.ceil(Math.sqrt(isolates.length * 1.5))));
      const gridW = cols * (CARD_W + gapX) - gapX;
      const originX = Math.max(20, minExistingLeft - 140 - gridW);
      isolates.forEach((n, i) => {
        const col = i % cols;
        const row = Math.floor(i / cols);
        this.boxes.set(n.name, { x: originX + col * (CARD_W + gapX), y: 50 + row * (CARD_H + gapY) });
      });
    }
    const rawConnected = this.dagrePositionsFor(connected);
    if (rawConnected.size > 0) {
      let minX = Infinity, minY = Infinity;
      for (const p of rawConnected.values()) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
      }
      const originX = offsetAfterExisting ? maxExistingRight + 160 : minExistingLeft;
      for (const [name, p] of rawConnected) {
        this.boxes.set(name, { x: p.x - minX + originX, y: p.y - minY + 50 });
      }
    }
  }

  private setInitialReadableView(): void {
    if (this.boxes.size === 0) return;
    const vw = this.viewport.clientWidth || 900;
    const vh = this.viewport.clientHeight || 600;
    const degree = new Map<string, number>();
    for (const e of this.graph.edges) {
      degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
      degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
    }
    let hubName: string | null = null;
    let best = -1;
    for (const [name] of this.boxes) {
      const d = degree.get(name) ?? 0;
      if (d > best) {
        best = d;
        hubName = name;
      }
    }
    const hub = (hubName && this.boxes.get(hubName)) || [...this.boxes.values()][0];
    const ax = hub.x + CARD_W / 2;
    const ay = hub.y + CARD_H / 2;
    this.zoom = 0.85;
    this.panX = vw / 2 - ax * this.zoom;
    this.panY = vh / 2 - ay * this.zoom;
    this.applyTransform();
  }

  private fitToView(): void {
    if (this.boxes.size === 0) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const b of this.boxes.values()) {
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + CARD_W);
      maxY = Math.max(maxY, b.y + CARD_H);
    }
    const vw = this.viewport.clientWidth || 900;
    const vh = this.viewport.clientHeight || 600;
    const pad = 50;
    const scale = Math.min((vw - pad * 2) / Math.max(1, maxX - minX), (vh - pad * 2) / Math.max(1, maxY - minY), 1.1);
    this.zoom = Math.max(0.12, Math.min(scale, 2.5));
    this.panX = (vw - (maxX - minX) * this.zoom) / 2 - minX * this.zoom;
    this.panY = (vh - (maxY - minY) * this.zoom) / 2 - minY * this.zoom;
    this.applyTransform();
  }

  private buildGraphDom(): void {
    this.cardsLayer.innerHTML = "";
    this.edgesGroup.innerHTML = "";
    this.cardEls.clear();
    this.edgeEls.clear();
    this.edgeOffsets.clear();

    const pairCounts = new Map<string, number>();
    const pairSeen = new Map<string, number>();
    for (const e of this.graph.edges) {
      const key = `${e.from}->${e.to}`;
      pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
    }
    for (const e of this.graph.edges) {
      const key = `${e.from}->${e.to}`;
      const n = pairCounts.get(key) ?? 1;
      if (n > 1) {
        const idx = pairSeen.get(key) ?? 0;
        pairSeen.set(key, idx + 1);
        this.edgeOffsets.set(e.id, (idx - (n - 1) / 2) * 28);
      }
    }

    for (const e of this.graph.edges) {
      const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
      g.setAttribute("class", `prod-edge prod-edge-${e.kind}`);
      g.dataset.from = e.from;
      g.dataset.to = e.to;
      g.dataset.kind = e.kind;
      const color = e.kind === "cost" ? PRODUCTION_COST_LINK_COLOR : PRODUCTION_OUTPUT_LINK_COLOR;
      const marker = e.kind === "cost" ? "url(#prod-arrow-cost)" : "url(#prod-arrow-output)";

      const visible = document.createElementNS("http://www.w3.org/2000/svg", "path");
      visible.setAttribute("class", "prod-edge-path");
      visible.setAttribute("fill", "none");
      visible.setAttribute("stroke", color);
      visible.setAttribute("stroke-width", "1.8");
      visible.setAttribute("marker-end", marker);

      const hit = document.createElementNS("http://www.w3.org/2000/svg", "path");
      hit.setAttribute("class", "prod-edge-hit");
      hit.setAttribute("fill", "none");
      hit.setAttribute("stroke", "rgba(0,0,0,0)");
      hit.setAttribute("stroke-width", "12");

      const tip = document.createElementNS("http://www.w3.org/2000/svg", "title");
      const parts = [`${e.from} → ${e.to}`, e.origins.join(" + ")];
      if (e.addons.length > 0) parts.push(`WithAddons: ${e.addons.join(", ")}`);
      tip.textContent = parts.join(" — ");
      hit.appendChild(tip);

      g.append(visible, hit);
      this.edgesGroup.appendChild(g);
      this.edgeEls.set(e.id, { group: g, visible });
    }

    for (const node of this.graph.nodes) {
      const el = document.createElement("div");
      el.className = "prod-card";
      el.dataset.name = node.name;
      el.dataset.class = node.className;
      el.style.width = `${CARD_W}px`;
      el.style.height = `${CARD_H}px`;
      el.style.borderColor = itemBorderColorForClass(node.className);
      const marks: string[] = [];
      if (node.requiresEnergy) {
        marks.push(`<span class="prod-mark-sq prod-mark-energy" title="Requires Energy (marker; no link drawn)"></span>`);
      }
      if (node.requiresNanites) {
        marks.push(`<span class="prod-mark-sq prod-mark-nanites" title="Requires Nanites (marker; no link drawn)"></span>`);
      }
      el.innerHTML = `
        <div class="prod-card-name" title="${escapeHtml(node.name)}">${escapeHtml(node.name)}</div>
        <div class="prod-card-row"><span class="prod-card-k">ID</span> ${node.id}</div>
        <div class="prod-card-row prod-card-type" style="color:${itemBorderColorForClass(node.className)}">${escapeHtml(node.className)}</div>
        ${marks.length > 0 ? `<div class="prod-card-marks">${marks.join("")}</div>` : ""}
      `;
      el.addEventListener("pointerdown", (ev) => this.startCardPointer(ev, node.name));
      this.cardsLayer.appendChild(el);
      this.cardEls.set(node.name, el);
    }
  }

  private positionDom(): void {
    this.applyTransform();
    for (const [name, el] of this.cardEls) {
      const b = this.boxes.get(name);
      if (!b) continue;
      el.style.left = `${b.x}px`;
      el.style.top = `${b.y}px`;
    }
    for (const e of this.graph.edges) {
      const refs = this.edgeEls.get(e.id);
      const s = this.boxes.get(e.from);
      const t = this.boxes.get(e.to);
      if (!refs || !s || !t) continue;
      const sx = s.x + CARD_W;
      const sy = s.y + CARD_H / 2;
      const tx = t.x;
      const ty = t.y + CARD_H / 2;
      const dx = Math.max(35, Math.abs(tx - sx) * 0.45);
      const off = this.edgeOffsets.get(e.id) ?? 0;
      const d = `M ${sx} ${sy} C ${sx + dx} ${sy + off}, ${tx - dx} ${ty + off}, ${tx} ${ty}`;
      refs.visible.setAttribute("d", d);
      const hit = refs.group.querySelector(".prod-edge-hit");
      if (hit) hit.setAttribute("d", d);
    }
  }

  private applyTransform(): void {
    this.world.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom})`;
  }

  private applySelectionStyles(): void {
    const sel = this.selectedName;
    const neighbors = new Set<string>();
    if (sel !== null) {
      for (const e of this.graph.edges) {
        if (e.from === sel) neighbors.add(e.to);
        if (e.to === sel) neighbors.add(e.from);
      }
      neighbors.add(sel);
    }

    for (const [name, el] of this.cardEls) {
      el.classList.toggle("selected", sel !== null && name === sel);
      el.classList.toggle("connected", sel !== null && neighbors.has(name) && name !== sel);
      el.classList.toggle("dimmed", sel !== null && !neighbors.has(name));
    }

    for (const e of this.graph.edges) {
      const refs = this.edgeEls.get(e.id);
      if (!refs) continue;
      const touches = sel !== null && (e.from === sel || e.to === sel);
      refs.group.classList.toggle("highlighted", touches);
      refs.group.classList.toggle("dimmed", sel !== null && !touches);
      refs.visible.setAttribute("stroke-width", touches ? "2.8" : "1.8");
    }
  }

  private applyFilter(): void {
    const q = this.filterQuery;
    const matching = new Set<string>();
    for (const n of this.graph.nodes) {
      const match =
        q === "" ||
        n.name.toLowerCase().includes(q) ||
        String(n.id).includes(q) ||
        n.className.toLowerCase().includes(q);
      if (match) matching.add(n.name);
      const el = this.cardEls.get(n.name);
      if (el) {
        el.classList.toggle("filter-dim", q !== "" && !match);
        el.classList.toggle("filter-match", q !== "" && match);
      }
    }
    for (const e of this.graph.edges) {
      const refs = this.edgeEls.get(e.id);
      if (!refs) continue;
      refs.group.classList.toggle("filter-dim", q !== "" && (!matching.has(e.from) || !matching.has(e.to)));
    }
  }

  selectItem(name: string | null, opts?: { ensureVisible?: boolean }): void {
    if (name !== null && !this.itemByName.has(name)) return;
    this.selectedName = name;
    this.applySelectionStyles();
    this.renderDetails();
    if (opts?.ensureVisible && name !== null) {
      const b = this.boxes.get(name);
      if (b) {
        const vw = this.viewport.clientWidth || 900;
        const vh = this.viewport.clientHeight || 600;
        const sx = this.panX + b.x * this.zoom;
        const sy = this.panY + b.y * this.zoom;
        const pad = 70;
        let changed = false;
        if (sx < pad || sx > vw - pad - CARD_W * this.zoom) {
          this.panX = vw / 2 - (b.x + CARD_W / 2) * this.zoom;
          changed = true;
        }
        if (sy < pad || sy > vh - pad - CARD_H * this.zoom) {
          this.panY = vh / 2 - (b.y + CARD_H / 2) * this.zoom;
          changed = true;
        }
        if (changed) this.applyTransform();
      }
    }
    this.scheduleSaveView();
  }

  private renderDetails(): void {
    const item = this.selectedName !== null ? this.itemByName.get(this.selectedName) : undefined;
    if (!item) {
      const classCounts = new Map<string, number>();
      for (const n of this.graph.nodes) classCounts.set(n.className, (classCounts.get(n.className) ?? 0) + 1);
      const rows = [...classCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(
          ([cls, cnt]) =>
            `<div class="prod-stat-row"><span class="prod-stat-dot" style="background:${itemBorderColorForClass(cls)}"></span>${escapeHtml(cls)} <span class="prod-stat-val">${cnt}</span></div>`,
        )
        .join("");
      const costCount = this.graph.edges.filter((e) => e.kind === "cost").length;
      const outCount = this.graph.edges.filter((e) => e.kind === "production").length;
      this.detailsEl.innerHTML = `
        <h2 class="prod-details-h2">Production</h2>
        <div class="prod-details-muted">Select an item card on the canvas to view its details. Click connected names below a card to navigate links.</div>
        <div class="prod-section-title">Totals</div>
        <div class="prod-kv"><span>Items &amp; groups</span><span>${this.graph.nodes.length}</span></div>
        <div class="prod-kv"><span>STDCosts links</span><span style="color:${PRODUCTION_COST_LINK_COLOR}">${costCount}</span></div>
        <div class="prod-kv"><span>Production links</span><span style="color:${PRODUCTION_OUTPUT_LINK_COLOR}">${outCount}</span></div>
        ${this.parseErrors.length > 0 ? `<div class="prod-section-title">Parse notes (${this.parseErrors.length})</div><pre class="prod-raw-lua">${escapeHtml(this.parseErrors.slice(0, 40).join("\n"))}</pre>` : ""}
        <div class="prod-section-title">By constructor class</div>
        ${rows}
      `;
      return;
    }

    const color = itemBorderColorForClass(item.className);
    const groupsText = item.groups.length > 0 ? item.groups.map(escapeHtml).join(", ") : "—";

    const costRows = item.costs
      .map((c) => {
        if (c.key === "Energy" || c.key === "AnyEnergy") {
          return `<div class="prod-ref-row prod-ref-muted"><span class="prod-mark-sq prod-mark-energy"></span><span>${escapeHtml(c.key)}</span> <code>${escapeHtml(c.rawValue)}</code> <span class="prod-ref-meta-inline">(Energy marker)</span></div>`;
        }
        if (c.key === "Nanites") {
          return `<div class="prod-ref-row prod-ref-muted"><span class="prod-mark-sq prod-mark-nanites"></span><span>Nanites</span> <code>${escapeHtml(c.rawValue)}</code> <span class="prod-ref-meta-inline">(marker)</span></div>`;
        }
        if (c.isTimeToMake) {
          return `<div class="prod-ref-row prod-ref-muted"><span>TimeToMake</span> <code>${escapeHtml(c.rawValue)}</code></div>`;
        }
        const target = c.targetName;
        if (!target) {
          return `<div class="prod-ref-row"><span>${escapeHtml(c.key)}</span> <code>${escapeHtml(c.rawValue)}</code> <span class="prod-warn">unresolved</span></div>`;
        }
        if (!this.itemByName.has(target)) {
          return `<div class="prod-ref-row prod-ref-muted"><span>${escapeHtml(c.key)}</span> <code>${escapeHtml(c.rawValue)}</code></div>`;
        }
        const targetColor = itemBorderColorForClass(this.itemByName.get(target)?.className ?? "");
        return `<div class="prod-ref-row">
          <button type="button" class="prod-ref-link" data-jump="${escapeHtml(target)}" style="border-left-color:${targetColor}">${escapeHtml(target)}</button>
          <code class="prod-ref-raw">${escapeHtml(c.rawValue)}</code>
        </div>`;
      })
      .join("");

    const recipeRows = item.recipes
      .map((r) => {
        const target = r.targetName;
        const label = target && this.itemByName.has(target)
          ? `<button type="button" class="prod-ref-link prod-ref-link-prod" data-jump="${escapeHtml(target)}">${escapeHtml(target)}</button>`
          : `<span class="prod-ref-muted-label">${escapeHtml(r.key)}${target ? " (not on canvas)" : ""}</span>`;
        const meta: string[] = [];
        if (r.addons.length > 0) meta.push(`WithAddons: ${r.addons.join(", ")}`);
        if (r.hasOwnSTDCosts) meta.push("own STDCosts");
        return `<div class="prod-ref-row">${label}${meta.length ? `<span class="prod-ref-meta">${escapeHtml(meta.join(" · "))}</span>` : ""}</div>`;
      })
      .join("");

    const produceRows = item.produces
      .map((p) =>
        p.targetName && this.itemByName.has(p.targetName)
          ? `<div class="prod-ref-row"><button type="button" class="prod-ref-link prod-ref-link-prod" data-jump="${escapeHtml(p.targetName)}">${escapeHtml(p.targetName)}</button></div>`
          : `<div class="prod-ref-row prod-ref-muted-label">${escapeHtml(p.raw)}${p.targetName ? " (not on canvas)" : ""}</div>`,
      )
      .join("");

    this.detailsEl.innerHTML = `
      <div class="prod-detail-name">${escapeHtml(item.name)}</div>
      <div class="prod-kv"><span>ID</span><span>${item.id}</span></div>
      <div class="prod-kv"><span>Type</span><span style="color:${color};font-weight:600">${escapeHtml(item.className)}</span></div>
      <div class="prod-kv"><span>Groups</span><span>${groupsText}</span></div>
      <div class="prod-kv prod-kv-file"><span>Source</span><span>${escapeHtml(item.sourcePath)}</span></div>

      <div class="prod-section-title">STDCosts <span class="prod-legend-inline" style="color:${PRODUCTION_COST_LINK_COLOR}">→ links into this item</span></div>
      ${item.costs.length > 0 ? costRows : `<div class="prod-details-muted">No STDCosts</div>`}

      ${item.recipes.length > 0 ? `<div class="prod-section-title">Production <span class="prod-legend-inline" style="color:${PRODUCTION_OUTPUT_LINK_COLOR}">→ this facility produces</span></div>${recipeRows}` : ""}
      ${item.produces.length > 0 ? `<div class="prod-section-title">Produces <span class="prod-legend-inline" style="color:${PRODUCTION_OUTPUT_LINK_COLOR}">→ this facility produces</span></div>${produceRows}` : ""}

      <div class="prod-section-title">Lua item table <span class="prod-details-muted-inline">(read-only)</span></div>
      <pre class="prod-raw-lua">${escapeHtml(item.rawLua)}</pre>
    `;

    this.detailsEl.querySelectorAll<HTMLButtonElement>(".prod-ref-link").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.jump;
        if (target) this.selectItem(target, { ensureVisible: true });
      });
    });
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
        const nextZoom = Math.max(0.12, Math.min(2.5, this.zoom * factor));
        this.panX = mx - ((mx - this.panX) / this.zoom) * nextZoom;
        this.panY = my - ((my - this.panY) / this.zoom) * nextZoom;
        this.zoom = nextZoom;
        this.applyTransform();
        this.scheduleSaveView();
      },
      { passive: false },
    );

    this.viewport.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest(".prod-card")) return;
      const startX = e.clientX;
      const startY = e.clientY;
      const startPanX = this.panX;
      const startPanY = this.panY;
      let moved = false;
      this.viewport.setPointerCapture(e.pointerId);
      this.viewport.classList.add("panning");

      const onMove = (ev: PointerEvent) => {
        if (Math.abs(ev.clientX - startX) > 3 || Math.abs(ev.clientY - startY) > 3) moved = true;
        this.panX = startPanX + (ev.clientX - startX);
        this.panY = startPanY + (ev.clientY - startY);
        this.applyTransform();
      };
      const onUp = (ev: PointerEvent) => {
        this.viewport.releasePointerCapture(ev.pointerId);
        this.viewport.classList.remove("panning");
        this.viewport.removeEventListener("pointermove", onMove);
        this.viewport.removeEventListener("pointerup", onUp);
        if (!moved) this.selectItem(null);
        this.scheduleSaveView();
      };
      this.viewport.addEventListener("pointermove", onMove);
      this.viewport.addEventListener("pointerup", onUp);
    });
  }

  private startCardPointer(e: PointerEvent, name: string): void {
    if (e.button !== 0) return;
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    const box = this.boxes.get(name);
    if (!box) return;
    el.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = box.x;
    const origY = box.y;
    let moved = false;

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / this.zoom;
      const dy = (ev.clientY - startY) / this.zoom;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
      box.x = origX + dx;
      box.y = origY + dy;
      this.positionDom();
    };
    const onUp = (ev: PointerEvent) => {
      el.releasePointerCapture(ev.pointerId);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      if (!moved) {
        this.selectItem(this.selectedName === name ? null : name);
      }
      this.scheduleSaveView();
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
  }

  private bindSplitter(): void {
    const splitter = this.container.querySelector<HTMLElement>(".prod-splitter")!;
    splitter.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      splitter.setPointerCapture(e.pointerId);
      splitter.classList.add("dragging");
      const startX = e.clientX;
      const startW = this.detailsWidth;
      const onMove = (ev: PointerEvent) => {
        this.detailsWidth = Math.max(280, Math.min(900, startW + (startX - ev.clientX)));
        this.detailsEl.style.width = `${this.detailsWidth}px`;
      };
      const onUp = (ev: PointerEvent) => {
        splitter.releasePointerCapture(ev.pointerId);
        splitter.classList.remove("dragging");
        splitter.removeEventListener("pointermove", onMove);
        splitter.removeEventListener("pointerup", onUp);
        this.scheduleSaveView();
      };
      splitter.addEventListener("pointermove", onMove);
      splitter.addEventListener("pointerup", onUp);
    });
  }

  private readSavedMap(): Record<string, SavedProdState> {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  flushSaveView(): void {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.saveNow();
  }

  private scheduleSaveView(): void {
    if (!this.loadedOnce) return;
    this.flushSaveView();
  }

  private saveNow(): void {
    if (!this.loadedOnce || !this.loadedFolder || this.boxes.size === 0) return;
    try {
      const all = this.readSavedMap();
      const positions: Record<string, { x: number; y: number }> = {};
      for (const [name, b] of this.boxes) positions[name] = { x: b.x, y: b.y };
      all[this.folderKey(this.loadedFolder)] = {
        positions,
        panX: this.panX,
        panY: this.panY,
        zoom: this.zoom,
        detailsWidth: this.detailsWidth,
        selectedId: this.selectedName,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
    } catch {
      // Storage unavailable — ignore
    }
  }
}
