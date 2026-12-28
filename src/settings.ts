const STORAGE_KEY = "questseditor.settings";

export const DETAILS_PANEL_ZOOM = 1.25;
export const DEFAULT_DETAILS_PANEL_WIDTH = 615;

export interface AppSettings {
  detailsPanelWidth: number;
}

const DEFAULTS: AppSettings = {
  detailsPanelWidth: DEFAULT_DETAILS_PANEL_WIDTH,
};

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULTS };
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      detailsPanelWidth:
        typeof parsed.detailsPanelWidth === "number" &&
        Number.isFinite(parsed.detailsPanelWidth) &&
        parsed.detailsPanelWidth >= 260
          ? parsed.detailsPanelWidth
          : DEFAULTS.detailsPanelWidth,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Storage unavailable — keep running without persistence
  }
}
