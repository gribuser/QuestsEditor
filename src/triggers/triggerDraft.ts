import * as luaparseModule from "luaparse";
import type { Expression, TableConstructorExpression, TableKey, TableKeyString } from "luaparse";
import { cjsDefault } from "../lib/cjsInterop";
import { quoteLuaString } from "../lua/patch";
import { stringLiteralValue } from "../lua/parseQuests";
import type { QuestTriggerInfo } from "../lua/types";
import {
  type CatalogIndex,
  catalogChoiceFromSource,
  INTERACTION_STAGES,
  inventoryNatureFromSource,
  inventoryNatureToLua,
  INVENTORY_NATURE_NAMES,
  resolveCatalogChoice,
  toCatalogItemLua,
  UI_CLICK_BLOCKS,
} from "./triggerCatalog";

const { parse } = cjsDefault(luaparseModule);

export interface GpRowDraft {
  key: string;
  statesText: string;
}

export interface CompRowDraft {
  c1: string;
  c2: string;
  minLvl: string;
  bOk: string;
  num: string;
}

export interface LocRowDraft {
  x: string;
  y: string;
  dist: string;
  z: string;
  zdist: string;
}

export interface LootRowDraft {
  nature: string;
  cargo: string;
  minLvl: string;
  count: string;
}

export interface UiRowDraft {
  block: string;
  tag: string;
}

export type TriggerValueDraft =
  | { kind: "GameProgress"; rows: GpRowDraft[] }
  | { kind: "Construction"; rows: CompRowDraft[]; bIsOk: string }
  | { kind: "Location"; rows: LocRowDraft[] }
  | { kind: "Interaction"; stage: string; classId: string; recipeId: string; uid: string }
  | { kind: "Loot"; rows: LootRowDraft[] }
  | { kind: "UI"; rows: UiRowDraft[] }
  | { kind: "Direct" }
  | { kind: "RawTable"; source: string }
  | { kind: "NonTable"; source: string };

export interface TriggerFilterDraft {
  origIndex: number | null;
  present: boolean;
  eventName: string;
  initialEventName: string;
  value: TriggerValueDraft;
  initialValue: TriggerValueDraft;
}

export interface TriggerSectionDraft {
  delayText: string;
  checkModeAnd: boolean;
  filters: TriggerFilterDraft[];
}

export interface TriggerValidationContext {
  questNames: ReadonlySet<string>;
  catalogIdx: CatalogIndex;
}

export function isConstructionEvent(eventName: string): boolean {
  return (
    eventName === "ConstructionProgressBlueprint" ||
    eventName === "ConstructionProgressPlaced" ||
    eventName === "ConstructionProgressFinished" ||
    eventName === "ConstructionFinished"
  );
}

export function isSingleLuaExpr(code: string): boolean {
  const s = code.trim();
  if (!s) return false;
  try {
    const chunk = parse("return " + s, { luaVersion: "5.3" });
    const stmt = chunk.body[0] as { type?: string; arguments?: unknown[] } | undefined;
    return chunk.body.length === 1 && stmt?.type === "ReturnStatement" && stmt.arguments?.length === 1;
  } catch {
    return false;
  }
}

export function isSingleLuaTable(code: string): boolean {
  const s = code.trim();
  if (!s) return false;
  try {
    const chunk = parse("return " + s, { luaVersion: "5.3" });
    const stmt = chunk.body[0] as { type?: string; arguments?: Array<{ type: string }> } | undefined;
    return (
      chunk.body.length === 1 &&
      stmt?.type === "ReturnStatement" &&
      stmt.arguments?.length === 1 &&
      stmt.arguments[0].type === "TableConstructorExpression"
    );
  } catch {
    return false;
  }
}


function isTable(e: Expression | undefined): e is TableConstructorExpression {
  return e?.type === "TableConstructorExpression";
}

function arrayExprs(t: TableConstructorExpression | null): Expression[] {
  if (!t) return [];
  return t.fields.filter((f) => f.type === "TableValue").map((f) => (f as { value: Expression }).value);
}

function namedFieldValue(t: TableConstructorExpression | null, name: string): Expression | undefined {
  if (!t) return undefined;
  for (const f of t.fields) {
    if (f.type === "TableKeyString" && (f as TableKeyString).key.name === name) return (f as TableKeyString).value;
    if (f.type === "TableKey" && stringLiteralValue((f as TableKey).key) === name) return (f as TableKey).value;
  }
  return undefined;
}

function rawOf(expr: Expression | undefined, text: string): string {
  if (!expr || expr.type === "NilLiteral") return "";
  const r = (expr as unknown as { range: [number, number] }).range;
  return text.slice(r[0], r[1]).trim();
}

function rawNonNil(expr: Expression | undefined, text: string): string {
  return rawOf(expr, text);
}

export function defaultValueDraftForEvent(
  eventName: string,
  questNames: readonly string[],
  catalogIdx: CatalogIndex,
): TriggerValueDraft {
  const firstQuest = [...questNames].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))[0] ?? "";
  const fallbackCat = catalogIdx.byName.get("Cradle_BaseClass") ?? [...catalogIdx.byName.values()][0];
  const catDisplay = fallbackCat ? `${fallbackCat.name} (${fallbackCat.id})` : "";
  const energyCat = catalogIdx.byName.get("Energy") ?? fallbackCat;
  const energyDisplay = energyCat ? `${energyCat.name} (${energyCat.id})` : "";

  if (eventName === "GameProgress") {
    return { kind: "GameProgress", rows: [{ key: firstQuest, statesText: "-1" }] };
  }
  if (isConstructionEvent(eventName)) {
    return {
      kind: "Construction",
      rows: [{ c1: "", c2: catDisplay, minLvl: "", bOk: "nil", num: "1" }],
      bIsOk: "",
    };
  }
  if (eventName === "LocationReached") {
    return { kind: "Location", rows: [{ x: "0", y: "0", dist: "100", z: "", zdist: "" }] };
  }
  if (eventName === "Interaction") {
    return { kind: "Interaction", stage: "Execute", classId: catDisplay, recipeId: "", uid: "" };
  }
  if (eventName === "LootExchange") {
    return {
      kind: "Loot",
      rows: [{ nature: "AvatarBackpack", cargo: energyDisplay, minLvl: "0", count: "1" }],
    };
  }
  if (eventName === "UI_ElementClick") {
    return { kind: "UI", rows: [{ block: "GlobalMap", tag: "Open" }] };
  }
  if (eventName === "DirectTrigger") {
    return { kind: "Direct" };
  }
  return { kind: "RawTable", source: "{}" };
}

export function extractTriggerValueDraft(
  expr: Expression,
  eventName: string,
  text: string,
  catalogIdx: CatalogIndex,
): TriggerValueDraft {
  const r = (expr as unknown as { range: [number, number] }).range;
  const raw = text.slice(r[0], r[1]).trim();
  if (!isTable(expr)) {
    return { kind: "NonTable", source: raw };
  }

  if (isConstructionEvent(eventName)) {
    const comp = namedFieldValue(expr, "Composition");
    const rowsForComp = isTable(comp) ? arrayExprs(comp) : [];
    const rows: CompRowDraft[] = rowsForComp.map((rowExpr) => {
      const items = isTable(rowExpr) ? arrayExprs(rowExpr) : [];
      return {
        c1: catalogChoiceFromSource(rawOf(items[0], text), catalogIdx),
        c2: catalogChoiceFromSource(rawOf(items[1], text), catalogIdx),
        minLvl: rawOf(items[2], text),
        bOk: items[3] ? rawNonNil(items[3], text) || "nil" : "nil",
        num: rawOf(items[4], text),
      };
    });
    const bRaw = rawOf(namedFieldValue(expr, "bIsOk"), text);
    return { kind: "Construction", rows, bIsOk: bRaw === "true" || bRaw === "false" ? bRaw : "" };
  }

  if (eventName === "GameProgress") {
    const gpRows: GpRowDraft[] = [];
    for (const f of expr.fields) {
      if (f.type === "TableKey") {
        const k = stringLiteralValue((f as TableKey).key);
        if (k !== null) {
          const val = (f as TableKey).value;
          const nums = isTable(val) ? arrayExprs(val).map((e) => rawOf(e, text)).filter(Boolean) : [rawOf(val, text)].filter(Boolean);
          gpRows.push({ key: k, statesText: nums.join(", ") });
        }
      } else if (f.type === "TableKeyString") {
        const fks = f as TableKeyString;
        const val = fks.value;
        const nums = isTable(val) ? arrayExprs(val).map((e) => rawOf(e, text)) : [rawOf(val, text)];
        gpRows.push({ key: fks.key.name, statesText: nums.join(", ") });
      }
    }
    return { kind: "GameProgress", rows: gpRows };
  }

  if (eventName === "LocationReached") {
    const rows: LocRowDraft[] = arrayExprs(expr).map((re) => {
      const items = isTable(re) ? arrayExprs(re) : [];
      return {
        x: rawOf(items[0], text),
        y: rawOf(items[1], text),
        dist: rawOf(items[2], text),
        z: rawOf(items[3], text),
        zdist: rawOf(items[4], text),
      };
    });
    return { kind: "Location", rows };
  }

  if (eventName === "Interaction") {
    const arr = arrayExprs(expr);
    const stage = stringLiteralValue(arr[0] ?? ({} as Expression)) ?? rawOf(arr[0], text);
    return {
      kind: "Interaction",
      stage,
      classId: catalogChoiceFromSource(rawOf(arr[1], text), catalogIdx),
      recipeId: catalogChoiceFromSource(rawOf(arr[2], text), catalogIdx),
      uid: rawOf(arr[3], text),
    };
  }

  if (eventName === "LootExchange") {
    const rows: LootRowDraft[] = arrayExprs(expr).map((re) => {
      const items = isTable(re) ? arrayExprs(re) : [];
      return {
        nature: inventoryNatureFromSource(rawOf(items[0], text)) || "AvatarBackpack",
        cargo: catalogChoiceFromSource(rawOf(items[1], text), catalogIdx),
        minLvl: rawOf(items[2], text),
        count: rawOf(items[3], text),
      };
    });
    return { kind: "Loot", rows };
  }

  if (eventName === "UI_ElementClick") {
    const arr = arrayExprs(expr);
    const rows: UiRowDraft[] = [];
    for (const re of arr) {
      if (isTable(re)) {
        const items = arrayExprs(re);
        const b = stringLiteralValue(items[0] ?? ({} as Expression));
        const t = stringLiteralValue(items[1] ?? ({} as Expression));
        rows.push({
          block: b !== null ? b : rawOf(items[0], text),
          tag: t !== null ? t : rawOf(items[1], text),
        });
      }
    }
    return { kind: "UI", rows };
  }

  if (eventName === "DirectTrigger") {
    return { kind: "Direct" };
  }

  return { kind: "RawTable", source: raw };
}

export function makeFilterDraftFromOrig(
  info: QuestTriggerInfo,
  origIndex: number,
  fileText: string,
  catalogIdx: CatalogIndex,
): TriggerFilterDraft {
  const val = extractTriggerValueDraft(info.valueExpr, info.eventName, fileText, catalogIdx);
  return {
    origIndex,
    present: true,
    eventName: info.eventName,
    initialEventName: info.eventName,
    value: structuredClone(val),
    initialValue: structuredClone(val),
  };
}

export function makeDefaultFilterDraft(
  eventName: string,
  questNames: readonly string[],
  catalogIdx: CatalogIndex,
): TriggerFilterDraft {
  const val = defaultValueDraftForEvent(eventName, questNames, catalogIdx);
  return {
    origIndex: null,
    present: true,
    eventName,
    initialEventName: "",
    value: val,
    initialValue: structuredClone(val),
  };
}

export function defaultSectionDraftFromInfo(
  info: import("../lua/types").TriggerSectionInfo,
  fileText: string,
  catalogIdx: CatalogIndex,
): TriggerSectionDraft {
  return {
    delayText: info.hasDelay ? info.delayRaw : "",
    checkModeAnd: info.hasCheckModeAnd && info.checkModeAndRaw.trim() === "true",
    filters: info.triggers.map((t, i) => makeFilterDraftFromOrig(t, i, fileText, catalogIdx)),
  };
}

function trimTrailingNils(parts: string[]): string[] {
  const out = [...parts];
  while (out.length > 1 && out[out.length - 1] === "nil") {
    out.pop();
  }
  return out;
}

function nilIfEmpty(s: string, fallback?: string): string {
  const t = s.trim();
  return t ? t : fallback ?? "nil";
}

export function serializeTriggerValueLua(value: TriggerValueDraft, catalogIdx: CatalogIndex): string {
  const catLua = (choice: string) => {
    const item = resolveCatalogChoice(choice, catalogIdx);
    if (!item) throw new Error(`Cannot serialize nonexistent catalog item: ${choice}`);
    return toCatalogItemLua(item);
  };

  switch (value.kind) {
    case "NonTable":
      return value.source;
    case "Direct":
      return "{}";
    case "RawTable":
      return value.source.trim() || "{}";
    case "GameProgress": {
      if (value.rows.length === 0) return "{}";
      const rows = value.rows.map((r) => {
        const states = r.statesText
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .join(", ");
        return `${luaQuestKeyString(r.key.trim())} = {${states}}`;
      });
      return `{ ${rows.join(", ")} }`;
    }
    case "Construction": {
      const rowLuals = value.rows.map((r) => {
        const c1 = r.c1.trim() ? catLua(r.c1) : "nil";
        const c2 = r.c2.trim() ? catLua(r.c2) : "nil";
        const row = [c1, c2, nilIfEmpty(r.minLvl, "nil"), r.bOk.trim() || "nil", nilIfEmpty(r.num)];
        return `{ ${row.join(", ")} }`;
      });
      const bOkPart = value.bIsOk === "true" || value.bIsOk === "false" ? `, bIsOk = ${value.bIsOk}` : "";
      return `{ Composition = { ${rowLuals.join(", ")} }${bOkPart} }`;
    }
    case "Location": {
      if (value.rows.length === 0) return "{}";
      const rows = value.rows.map((r) => {
        const hasZ = r.z.trim() !== "" || r.zdist.trim() !== "";
        const arr = hasZ
          ? [r.x.trim(), r.y.trim(), r.dist.trim(), r.z.trim() || "0", r.zdist.trim() || "100"]
          : [r.x.trim(), r.y.trim(), r.dist.trim()];
        return `{ ${arr.join(", ")} }`;
      });
      return `{ ${rows.join(", ")} }`;
    }
    case "Interaction": {
      const stage = value.stage.trim() ? quoteLuaString(value.stage.trim()) : "nil";
      const c1 = value.classId.trim() ? catLua(value.classId) : "nil";
      const c2 = value.recipeId.trim() ? catLua(value.recipeId) : "nil";
      const uid = nilIfEmpty(value.uid);
      const parts = trimTrailingNils([stage, c1, c2, uid]);
      return `{ ${parts.join(", ")} }`;
    }
    case "Loot": {
      if (value.rows.length === 0) return "{}";
      const rows = value.rows.map((r) => {
        const items = [
          inventoryNatureToLua(r.nature),
          r.cargo.trim() ? catLua(r.cargo) : "nil",
          nilIfEmpty(r.minLvl, "0"),
          nilIfEmpty(r.count, "1"),
        ];
        return `{ ${items.join(", ")} }`;
      });
      return `{ ${rows.join(", ")} }`;
    }
    case "UI": {
      if (value.rows.length === 0) return "{}";
      const rows = value.rows.map((r) => {
        const b = r.block.trim() ? quoteLuaString(r.block.trim()) : "nil";
        const t = r.tag.trim() ? quoteLuaString(r.tag.trim()) : "nil";
        return `{ ${b}, ${t} }`;
      });
      return `{ ${rows.join(", ")} }`;
    }
  }
}

function luaQuestKeyString(key: string): string {
  return "[" + quoteLuaString(key) + "]";
}

export function triggerValueDraftEqual(a: TriggerValueDraft, b: TriggerValueDraft): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "NonTable":
      return a.source.trim() === (b as { source: string }).source.trim();
    case "Direct":
      return true;
    case "RawTable":
      return a.source.trim() === (b as { source: string }).source.trim();
    case "GameProgress": {
      const br = (b as { rows: GpRowDraft[] }).rows;
      return a.rows.length === br.length && a.rows.every((r, i) => r.key.trim() === br[i].key.trim() && normalizeIntsText(r.statesText) === normalizeIntsText(br[i].statesText));
    }
    case "Construction": {
      const bb = b as { rows: CompRowDraft[]; bIsOk: string };
      return (
        a.bIsOk === bb.bIsOk &&
        a.rows.length === bb.rows.length &&
        a.rows.every((r, i) => {
          const o = bb.rows[i];
          return (
            r.c1.trim() === o.c1.trim() &&
            r.c2.trim() === o.c2.trim() &&
            normIntOrEmpty(r.minLvl) === normIntOrEmpty(o.minLvl) &&
            (r.bOk.trim() || "nil") === (o.bOk.trim() || "nil") &&
            normIntOrEmpty(r.num) === normIntOrEmpty(o.num)
          );
        })
      );
    }
    case "Location": {
      const br = (b as { rows: LocRowDraft[] }).rows;
      return a.rows.length === br.length && a.rows.every((r, i) => {
        const o = br[i];
        return r.x.trim() === o.x.trim() && r.y.trim() === o.y.trim() && r.dist.trim() === o.dist.trim() && r.z.trim() === o.z.trim() && r.zdist.trim() === o.zdist.trim();
      });
    }
    case "Interaction": {
      const ob = b as { stage: string; classId: string; recipeId: string; uid: string };
      return (
        a.stage.trim() === ob.stage.trim() &&
        a.classId.trim() === ob.classId.trim() &&
        a.recipeId.trim() === ob.recipeId.trim() &&
        normIntOrEmpty(a.uid) === normIntOrEmpty(ob.uid)
      );
    }
    case "Loot": {
      const br = (b as { rows: LootRowDraft[] }).rows;
      return a.rows.length === br.length && a.rows.every((r, i) => {
        const o = br[i];
        return r.nature.trim() === o.nature.trim() && r.cargo.trim() === o.cargo.trim() && normIntOrEmpty(r.minLvl, "0") === normIntOrEmpty(o.minLvl, "0") && normIntOrEmpty(r.count, "1") === normIntOrEmpty(o.count, "1");
      });
    }
    case "UI": {
      const br = (b as { rows: UiRowDraft[] }).rows;
      return a.rows.length === br.length && a.rows.every((r, i) => r.block.trim() === br[i].block.trim() && r.tag.trim() === br[i].tag.trim());
    }
  }
}

function normIntOrEmpty(s: string, def = ""): string {
  const t = s.trim();
  if (!t) return def;
  return /^-?\d+$/.test(t) ? String(Number(t)) : t;
}

function normalizeIntsText(s: string): string {
  return s.split(",").map((p) => p.trim()).filter(Boolean).map((p) => (/^-?\d+$/.test(p) ? String(Number(p)) : p)).join(",");
}

export function isFilterDraftModified(d: TriggerFilterDraft): boolean {
  if (!d.present) {
    return false;
  }
  if (d.origIndex === null) {
    return true;
  }
  if (d.eventName !== d.initialEventName) {
    return true;
  }
  return !triggerValueDraftEqual(d.value, d.initialValue);
}

export function validateTriggerSectionDraft(
  sectionLabel: string,
  draft: TriggerSectionDraft,
  ctx: TriggerValidationContext,
): string[] {
  const errors: string[] = [];
  if (draft.delayText.trim() !== "" && !isSingleLuaExpr(draft.delayText)) {
    errors.push(`${sectionLabel}: Delay must be a valid single Lua number/expression (or empty)`);
  }

  const seenEvents = new Map<string, number>();
  for (const f of draft.filters) {
    if (f.present) seenEvents.set(f.eventName, (seenEvents.get(f.eventName) ?? 0) + 1);
  }
  for (const [ev, count] of seenEvents) {
    if (count > 1) {
      errors.push(sectionLabel + ": duplicate trigger type " + ev + " (each event type can appear only once per Triggers table)");
    }
  }

  draft.filters.forEach((d, i) => {
    if (!d.present) return;
    const label = `${sectionLabel} filter ${i + 1} (${d.eventName})`;
    errors.push(...validateTriggerValueDraft(d.value, label, ctx));
  });
  return errors;
}

export function validateTriggerValueDraft(
  value: TriggerValueDraft,
  label: string,
  ctx: TriggerValidationContext,
): string[] {
  const errors: string[] = [];
  const checkCat = (v: string, fieldLabel: string, required: boolean) => {
    if (!v.trim()) {
      if (required) errors.push(`${label}: ${fieldLabel} is required (select from list)`);
      return;
    }
    if (!resolveCatalogChoice(v, ctx.catalogIdx)) {
      errors.push(`${label}: ${fieldLabel} "${v.trim()}" is not an existing item/structure in catalog`);
    }
  };

  switch (value.kind) {
    case "NonTable":
      break;
    case "Direct":
      break;
    case "RawTable":
      if (!isSingleLuaTable(value.source)) {
        errors.push(`${label}: value must be a valid Lua table`);
      }
      break;
    case "GameProgress": {
      if (value.rows.length === 0) {
        errors.push(`${label}: GameProgress needs at least one quest condition`);
      }
      value.rows.forEach((r, i) => {
        if (!ctx.questNames.has(r.key.trim())) {
          errors.push(`${label}: quest "${r.key.trim()}" in row ${i + 1} does not exist`);
        }
        const st = r.statesText.trim();
        if (!/^-?\d+(\s*,\s*-?\d+)*$/.test(st)) {
          errors.push(`${label}: states for "${r.key.trim()}" must be comma-separated integers (e.g. -1 or 0, 1)`);
        }
      });
      break;
    }
    case "Construction": {
      if (value.bIsOk !== "" && value.bIsOk !== "true" && value.bIsOk !== "false") {
        errors.push(`${label}: bIsOk must be true or false`);
      }
      value.rows.forEach((r, i) => {
        checkCat(r.c1, `Composition[${i + 1}] Class[1]`, false);
        checkCat(r.c2, `Composition[${i + 1}] Recipe[2]`, false);
        for (const [fieldName, raw] of [["MinLvl[3]", r.minLvl], ["Num[5]", r.num]] as const) {
          if (raw.trim() && !/^-?\d+$/.test(raw.trim())) {
            errors.push(`${label}: ${fieldName} must be an integer`);
          }
        }
      });
      break;
    }
    case "Location": {
      value.rows.forEach((r, i) => {
        for (const [name, v, required] of [["X", r.x, true], ["Y", r.y, true], ["Dist", r.dist, true], ["Z", r.z, false], ["ZDist", r.zdist, false]] as const) {
          if (required && !v.trim()) {
            errors.push(`${label}: point ${i + 1} ${name} is required`);
          } else if (v.trim() && !isSingleLuaExpr(v)) {
            errors.push(`${label}: point ${i + 1} ${name} must be a valid Lua number/expression`);
          }
        }
      });
      break;
    }
    case "Interaction": {
      if (value.stage.trim() && !INTERACTION_STAGES.includes(value.stage.trim())) {
        errors.push(`${label}: Interaction stage must be Init, Execute or Finish (or empty)`);
      }
      checkCat(value.classId, "ClassID[2]", false);
      checkCat(value.recipeId, "RecipeID[3]", false);
      if (value.uid.trim() && !/^\d+$/.test(value.uid.trim())) {
        errors.push(`${label}: UID[4] must be a non-negative integer`);
      }
      break;
    }
    case "Loot": {
      value.rows.forEach((r, i) => {
        if (!r.nature.trim()) {
          errors.push(`${label}: Loot row ${i + 1} InventoryNature is required`);
        } else if (!INVENTORY_NATURE_NAMES.includes(r.nature.trim()) && !/^P2PDOM\.InventoryNature\.\w+$/.test(r.nature.trim())) {
          errors.push(`${label}: Loot row ${i + 1} InventoryNature must be one of ${INVENTORY_NATURE_NAMES.join(", ")}`);
        }
        checkCat(r.cargo, `Loot row ${i + 1} Cargo`, true);
        if (r.minLvl.trim() && !/^\d+$/.test(r.minLvl.trim())) {
          errors.push(`${label}: Loot row ${i + 1} MinLvl must be a non-negative integer`);
        }
        if (!/^\d+$/.test(r.count.trim()) || Number(r.count.trim()) <= 0) {
          errors.push(`${label}: Loot row ${i + 1} Count must be a positive integer`);
        }
      });
      break;
    }
    case "UI": {
      value.rows.forEach((r, i) => {
        if (r.block.trim() && !UI_CLICK_BLOCKS.includes(r.block.trim())) {
          errors.push(`${label}: UI row ${i + 1} block "${r.block.trim()}" must be one of ${UI_CLICK_BLOCKS.join(", ")} (or empty)`);
        }
      });
      break;
    }
  }

  return errors;
}

export function triggerFilterDraftEqual(a: TriggerFilterDraft, b: TriggerFilterDraft): boolean {
  if (
    a.origIndex !== b.origIndex ||
    a.present !== b.present ||
    a.eventName !== b.eventName ||
    a.initialEventName !== b.initialEventName
  ) {
    return false;
  }
  return triggerValueDraftEqual(a.value, b.value);
}

export function triggerSectionDraftEqual(a: TriggerSectionDraft, b: TriggerSectionDraft): boolean {
  if (a.delayText.trim() !== b.delayText.trim() || a.checkModeAnd !== b.checkModeAnd) {
    return false;
  }
  return a.filters.length === b.filters.length && a.filters.every((f, i) => triggerFilterDraftEqual(f, b.filters[i]));
}

export function triggerFilterKeyLua(eventName: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(eventName)) {
    return `[P2PDOM.GameProgressEvents.${eventName}]`;
  }
  return `[${quoteLuaString(eventName)}]`;
}

export function serializeTriggersSubTableLua(
  filters: ReadonlyArray<{ eventName: string; value: TriggerValueDraft }>,
  outerIndent: string,
  lineEnd: string,
  catalogIdx: CatalogIndex,
): string {
  if (filters.length === 0) {
    return "{}";
  }
  const innerIndent = outerIndent + "\t";
  const entries = filters.map(
    (f) => `${triggerFilterKeyLua(f.eventName)} = ${serializeTriggerValueLua(f.value, catalogIdx)}`,
  );
  return `{${lineEnd}${innerIndent}${entries.join(`,${lineEnd}${innerIndent}`)},${lineEnd}${outerIndent}}`;
}

export function serializeTriggerSectionLua(
  draft: TriggerSectionDraft,
  outerIndent: string,
  lineEnd: string,
  catalogIdx: CatalogIndex,
): string {
  const innerIndent = outerIndent + "\t";
  const parts: string[] = [];
  const present = draft.filters.filter((f) => f.present);
  if (present.length > 0) {
    parts.push(`Triggers = ${serializeTriggersSubTableLua(present, innerIndent, lineEnd, catalogIdx)}`);
  }
  if (draft.delayText.trim()) {
    parts.push(`Delay = ${draft.delayText.trim()}`);
  }
  if (draft.checkModeAnd) {
    parts.push("CheckModeAND = true");
  }
  if (parts.length === 0) {
    return "{}";
  }
  return `{${lineEnd}${innerIndent}${parts.join(`,${lineEnd}${innerIndent}`)},${lineEnd}${outerIndent}}`;
}
