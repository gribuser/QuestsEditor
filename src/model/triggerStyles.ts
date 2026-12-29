export interface TriggerStyle {
  letter: string;
  color: string;
  textColor: string;
}

export const TRIGGER_STYLES: Record<string, TriggerStyle> = {
  DirectTrigger: { letter: "D", color: "#9ca3af", textColor: "#111827" },
  LootExchange: { letter: "E", color: "#84cc16", textColor: "#111827" },
  LocationReached: { letter: "L", color: "#3b82f6", textColor: "#ffffff" },
  GameProgress: { letter: "G", color: "#facc15", textColor: "#111827" },
  Timer: { letter: "T", color: "#cbd5e1", textColor: "#111827" },
  Interaction: { letter: "I", color: "#d946ef", textColor: "#ffffff" },
  UI_ElementClick: { letter: "U", color: "#f97316", textColor: "#111827" },
  ConstructionProgressBlueprint: { letter: "C", color: "#14b8a6", textColor: "#111827" },
  ConstructionProgressPlaced: { letter: "C", color: "#14b8a6", textColor: "#111827" },
  ConstructionProgressFinished: { letter: "C", color: "#14b8a6", textColor: "#111827" },
  ConstructionFinished: { letter: "F", color: "#8b5cf6", textColor: "#ffffff" },
};

export const DEFAULT_TRIGGER_STYLE: TriggerStyle = {
  letter: "?",
  color: "#6b7280",
  textColor: "#ffffff",
};

export function triggerStyleFor(eventName: string): TriggerStyle {
  return TRIGGER_STYLES[eventName] ?? DEFAULT_TRIGGER_STYLE;
}
