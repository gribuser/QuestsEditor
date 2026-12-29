export const PRODUCTION_CLASS_COLORS: Record<string, string> = {
  TItemsGroup: "#6366f1",
  TBaseResource: "#22c55e",
  TConstructableItem: "#f97316",
  TMachine: "#a855f7",
  TUpgradableItem: "#eab308",
  TIngot: "#38bdf8",
  TMachineAddon: "#ec4899",
  TItem: "#94a3b8",
};

export const PRODUCTION_COST_LINK_COLOR = "#f59e0b";
export const PRODUCTION_OUTPUT_LINK_COLOR = "#38bdf8";

export function itemBorderColorForClass(className: string): string {
  return PRODUCTION_CLASS_COLORS[className] ?? "#9ca3af";
}
