const STORAGE_KEY = "questseditor.settings";

export const DETAILS_PANEL_ZOOM = 1.25;
export const DEFAULT_DETAILS_PANEL_WIDTH = 615;

export interface CanvasSavedView {
  positions: Record<string, { x: number; y: number }>;
  panX: number;
  panY: number;
  zoom: number;
  selectedId: string | null;
}

export interface AppSettings {
  detailsPanelWidth: number;
  canvasViews: Record<string, CanvasSavedView>;
}

const DEFAULTS: AppSettings = {
  detailsPanelWidth: DEFAULT_DETAILS_PANEL_WIDTH,
  canvasViews: {},
};

export function canvasFolderKey(folder: string): string {
  return folder.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function sanitizeCanvasView(raw: unknown): CanvasSavedView | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const r = raw as Partial<CanvasSavedView>;
  if (!isFiniteNumber(r.panX) || !isFiniteNumber(r.panY) || !isFiniteNumber(r.zoom) || r.zoom <= 0) {
    return null;
  }
  const positions: Record<string, { x: number; y: number }> = {};
  if (r.positions && typeof r.positions === "object") {
    for (const [id, p] of Object.entries(r.positions)) {
      if (p && typeof p === "object" && isFiniteNumber(p.x) && isFiniteNumber(p.y)) {
        positions[id] = { x: p.x, y: p.y };
      }
    }
  }
  return {
    positions,
    panX: r.panX,
    panY: r.panY,
    zoom: r.zoom,
    selectedId: typeof r.selectedId === "string" ? r.selectedId : null,
  };
}

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { detailsPanelWidth: DEFAULTS.detailsPanelWidth, canvasViews: {} };
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const canvasViews: Record<string, CanvasSavedView> = {};
    if (parsed.canvasViews && typeof parsed.canvasViews === "object") {
      for (const [key, val] of Object.entries(parsed.canvasViews)) {
        const v = sanitizeCanvasView(val);
        if (v) {
          canvasViews[key] = v;
        }
      }
    }
    return {
      detailsPanelWidth:
        typeof parsed.detailsPanelWidth === "number" &&
        Number.isFinite(parsed.detailsPanelWidth) &&
        parsed.detailsPanelWidth >= 260
          ? parsed.detailsPanelWidth
          : DEFAULTS.detailsPanelWidth,
      canvasViews,
    };
  } catch {
    return { detailsPanelWidth: DEFAULTS.detailsPanelWidth, canvasViews: {} };
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Storage unavailable — keep running without persistence
  }
}
