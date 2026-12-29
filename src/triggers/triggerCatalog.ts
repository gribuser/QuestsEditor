import { quoteLuaString } from "../lua/patch";

export interface CatalogItem {
  name: string;
  id: number;
}

export const CATALOG_DATALIST_ID = "qe-catalog-items-datalist";
export const QUEST_NAMES_DATALIST_ID = "qe-quest-names-datalist";

export const TRIGGER_EVENT_NAMES: readonly string[] = [
  "DirectTrigger",
  "LootExchange",
  "ConstructionStarted",
  "ConstructionFinished",
  "LocationReached",
  "GameProgress",
  "Timer",
  "QuickTimer",
  "Interaction",
  "UI_ElementClick",
  "ConstructionProgressBlueprint",
  "ConstructionProgressPlaced",
  "ConstructionProgressFinished",
];

export const INVENTORY_NATURE_NAMES: readonly string[] = [
  "AvatarBackpack",
  "ConstructionSite",
  "FactoryInGate",
  "FactoryOutGate",
  "Hauler",
  "Ship",
  "DeadMob",
  "LootOnTheGround",
  "Chest",
];

export const UI_CLICK_BLOCKS: readonly string[] = ["GlobalMap", "CameraAttach", "AddPartsToCS", "ViewMode"];

export const UI_CLICK_PAIRS: ReadonlyArray<{ block: string; tag: string }> = [
  { block: "GlobalMap", tag: "Open" },
  { block: "GlobalMap", tag: "Close" },
  { block: "CameraAttach", tag: "Toggle" },
  { block: "AddPartsToCS", tag: "" },
  { block: "ViewMode", tag: "" },
];

export const INTERACTION_STAGES: readonly string[] = ["Init", "Execute", "Finish"];

export function formatCatalogChoice(item: CatalogItem): string {
  return `${item.name} (${item.id})`;
}

export function toCatalogItemLua(item: CatalogItem): string {
  return `ProducibleItemsByName.${item.name}.ID`;
}

export interface CatalogIndex {
  byDisplay: Map<string, CatalogItem>;
  byName: Map<string, CatalogItem>;
  byIdText: Map<string, CatalogItem>;
}

export function buildCatalogIndex(catalog: readonly CatalogItem[]): CatalogIndex {
  const byDisplay = new Map<string, CatalogItem>();
  const byName = new Map<string, CatalogItem>();
  const byIdText = new Map<string, CatalogItem>();
  for (const item of catalog) {
    byDisplay.set(formatCatalogChoice(item), item);
    if (!byName.has(item.name)) byName.set(item.name, item);
    if (!byIdText.has(String(item.id))) byIdText.set(String(item.id), item);
  }
  return { byDisplay, byName, byIdText };
}

export function catalogChoiceFromSource(rawSource: string, idx: CatalogIndex): string {
  const t = rawSource.trim();
  if (!t) {
    return "";
  }
  const m = t.match(/^ProducibleItemsByName\.([A-Za-z0-9_]+)\.ID$/);
  if (m) {
    const item = idx.byName.get(m[1]);
    return item ? formatCatalogChoice(item) : t;
  }
  if (/^\d+$/.test(t)) {
    const item = idx.byIdText.get(t);
    return item ? formatCatalogChoice(item) : t;
  }
  return t;
}

export function resolveCatalogChoice(input: string, idx: CatalogIndex): CatalogItem | null {
  const t = input.trim();
  if (!t) {
    return null;
  }
  const direct = idx.byDisplay.get(t);
  if (direct) {
    return direct;
  }
  if (idx.byName.has(t)) {
    return idx.byName.get(t)!;
  }
  if (/^\d+$/.test(t) && idx.byIdText.has(t)) {
    return idx.byIdText.get(t)!;
  }
  const m = t.match(/^ProducibleItemsByName\.([A-Za-z0-9_]+)\.ID$/);
  if (m && idx.byName.has(m[1])) {
    return idx.byName.get(m[1])!;
  }
  return null;
}

export function inventoryNatureFromSource(rawSource: string): string {
  const t = rawSource.trim();
  const m = t.match(/^P2PDOM\.InventoryNature\.([A-Za-z0-9_]+)$/);
  return m ? m[1] : t;
}

export function inventoryNatureToLua(draftValue: string): string {
  const v = draftValue.trim();
  if (v === "") {
    return "nil";
  }
  if (v.startsWith("P2PDOM.InventoryNature.")) {
    return v;
  }
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(v)) {
    return `P2PDOM.InventoryNature.${v}`;
  }
  return v;
}

export function ensureSharedDatalists(catalog: readonly CatalogItem[], questNames: readonly string[]): void {
  let catList = document.getElementById(CATALOG_DATALIST_ID) as HTMLDataListElement | null;
  if (!catList) {
    catList = document.createElement("datalist");
    catList.id = CATALOG_DATALIST_ID;
    document.body.appendChild(catList);
  }
  catList.innerHTML = "";
  for (const item of catalog) {
    const opt = document.createElement("option");
    opt.value = formatCatalogChoice(item);
    opt.label = item.name + " — ID " + item.id;
    catList.appendChild(opt);
  }

  let questList = document.getElementById(QUEST_NAMES_DATALIST_ID) as HTMLDataListElement | null;
  if (!questList) {
    questList = document.createElement("datalist");
    questList.id = QUEST_NAMES_DATALIST_ID;
    document.body.appendChild(questList);
  }
  questList.innerHTML = "";
  const sortedNames = [...questNames].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  for (const name of sortedNames) {
    const opt = document.createElement("option");
    opt.value = name;
    questList.appendChild(opt);
  }
}

export function luaQuestKey(questName: string): string {
  return `[${quoteLuaString(questName)}]`;
}
