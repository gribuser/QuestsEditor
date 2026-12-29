import * as luaparseModule from "luaparse";
import type {
  Expression,
  NumericLiteral,
  TableConstructorExpression,
  UnaryExpression,
} from "luaparse";
import { cjsDefault } from "../lib/cjsInterop";
import { spanOf } from "../lua/patch";
import { stringLiteralValue } from "../lua/parseQuests";
import type { LoadedFile, SourceSpan } from "../lua/types";

const { parse } = cjsDefault(luaparseModule);

export interface ProductionCostRef {
  key: string;
  rawValue: string;
  isTimeToMake: boolean;
  targetName: string | null;
}

export interface ProductionRecipeRef {
  key: string;
  addons: string[];
  hasOwnSTDCosts: boolean;
  targetName: string | null;
  rawValue: string;
}

export interface ProductionProduceRef {
  raw: string;
  targetName: string | null;
}

export const ENERGY_MARKER_NAME = "Energy";
export const ANY_ENERGY_NAME = "AnyEnergy";
export const NANITES_MARKER_NAME = "Nanites";
export const HIDDEN_PRODUCTION_ITEM_NAMES = new Set<string>([
  ENERGY_MARKER_NAME,
  ANY_ENERGY_NAME,
  NANITES_MARKER_NAME,
  "EquipmentWear",
  "TimeToMake",
]);

function isEnergyCostKey(key: string): boolean {
  return key === ENERGY_MARKER_NAME || key === ANY_ENERGY_NAME;
}

export interface ProductionItem {
  name: string;
  id: number;
  className: string;
  groups: string[];
  requiresEnergy: boolean;
  requiresNanites: boolean;
  sourcePath: string;
  absPath: string;
  itemTableSpan: SourceSpan;
  entryFieldSpan: SourceSpan;
  costs: ProductionCostRef[];
  recipes: ProductionRecipeRef[];
  produces: ProductionProduceRef[];
  rawLua: string;
}

export type ProductionLinkKind = "cost" | "production";

export interface ProductionEdge {
  id: string;
  from: string;
  to: string;
  kind: ProductionLinkKind;
  origins: string[];
  addons: string[];
}

export interface ProductionGraphModel {
  nodes: ProductionItem[];
  edges: ProductionEdge[];
  unresolvedCount: number;
}

type RawField = { type: string; key?: { type: string; name?: string; value?: unknown }; value: Expression };

function fieldKeyName(field: RawField): string | null {
  if (field.type === "TableKeyString" && field.key) {
    return field.key.name ?? null;
  }
  if (field.type === "TableKey" && field.key) {
    if (field.key.type === "StringLiteral") return String(field.key.value);
    if (field.key.type === "NumericLiteral") return String(field.key.value);
  }
  return null;
}

function tableFieldByName(table: TableConstructorExpression | null, name: string): RawField | null {
  if (!table) return null;
  for (const f of table.fields as unknown as RawField[]) {
    if (fieldKeyName(f) === name) return f;
  }
  return null;
}

function numericValue(expr: Expression | undefined): number | null {
  if (!expr) return null;
  if (expr.type === "NumericLiteral") return (expr as NumericLiteral).value;
  if (expr.type === "UnaryExpression") {
    const u = expr as UnaryExpression;
    if (u.operator === "-" && u.argument.type === "NumericLiteral") {
      return -(u.argument as NumericLiteral).value;
    }
  }
  return null;
}

function stringListFromTable(expr: Expression | undefined): string[] {
  if (!expr || expr.type !== "TableConstructorExpression") return [];
  const out: string[] = [];
  for (const f of (expr as TableConstructorExpression).fields as unknown as RawField[]) {
    const s = f.value ? stringLiteralValue(f.value) : null;
    if (s !== null) out.push(s);
  }
  return out;
}

interface RawItemEntry {
  name: string;
  className: string;
  itemTable: TableConstructorExpression;
  entryFieldSpan: SourceSpan;
  file: LoadedFile;
}

export interface ParseProductionResult {
  items: ProductionItem[];
  errors: string[];
}

export function parseProductionItems(files: readonly LoadedFile[]): ParseProductionResult {
  const sortedFiles = [...files].sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  const rawEntries: RawItemEntry[] = [];
  const errors: string[] = [];
  const seenTables = new Set<TableConstructorExpression>();

  for (const file of sortedFiles) {
    if (!file.text.includes("ProducibleItemsTables")) continue;
    let chunk;
    try {
      chunk = parse(file.text, { luaVersion: "5.3", ranges: true, locations: true });
    } catch (err) {
      errors.push(`${file.path}: parse error — ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }

    const varTables = new Map<string, TableConstructorExpression>();
    const registered: Array<{ kind: "var"; varName: string } | { kind: "literal"; table: TableConstructorExpression }> = [];

    for (const st of chunk.body) {
      if (st.type !== "AssignmentStatement" && st.type !== "LocalStatement") continue;
      const vars = st.variables;
      const inits = st.init ?? [];
      for (let i = 0; i < vars.length; i++) {
        const v = vars[i];
        const init = inits[i];
        if (v.type === "Identifier" && init && init.type === "TableConstructorExpression") {
          varTables.set((v as { name: string }).name, init as TableConstructorExpression);
        }
      }
    }

    for (const st of chunk.body) {
      if (st.type !== "AssignmentStatement") continue;
      const vars = st.variables;
      const inits = st.init ?? [];
      for (let i = 0; i < vars.length; i++) {
        const v = vars[i];
        const init = inits[i];
        if (
          v.type === "IndexExpression" &&
          (v as unknown as { base: Expression }).base.type === "Identifier" &&
          ((v as unknown as { base: { name: string } }).base.name === "ProducibleItemsTables") &&
          init
        ) {
          if (init.type === "Identifier") {
            registered.push({ kind: "var", varName: (init as { name: string }).name });
          } else if (init.type === "TableConstructorExpression") {
            registered.push({ kind: "literal", table: init as TableConstructorExpression });
          }
        }
      }
    }

    for (const reg of registered) {
      const table = reg.kind === "var" ? varTables.get(reg.varName) : reg.table;
      if (!table || seenTables.has(table)) continue;
      seenTables.add(table);

      for (const f of table.fields as unknown as RawField[]) {
        const key = fieldKeyName(f);
        if (!key) continue;
        const val = f.value as unknown as {
          type: string;
          base?: { type: string; base?: { type: string; name?: string }; identifier?: { name?: string } };
          arguments?: Expression[];
        };
        if (val.type !== "CallExpression" || !val.base || val.base.identifier?.name !== "New") {
          errors.push(`${file.path}: "${key}" is not a :New({...}) constructor — skipped`);
          continue;
        }
        const className =
          val.base.base && val.base.base.type === "Identifier" && val.base.base.name ? val.base.base.name : "TItem";
        const arg0 = val.arguments?.[0];
        if (!arg0 || arg0.type !== "TableConstructorExpression") {
          errors.push(`${file.path}: "${key}" constructor has no table literal argument — skipped`);
          continue;
        }
        rawEntries.push({
          name: key,
          className,
          itemTable: arg0 as TableConstructorExpression,
          entryFieldSpan: spanOf(f),
          file,
        });
      }
    }
  }

  const byName = new Map<string, ProductionItem>();
  const byId = new Map<number, ProductionItem>();
  const items: ProductionItem[] = [];

  for (const r of rawEntries) {
    if (byName.has(r.name)) {
      errors.push(`${r.file.path}: duplicate item/group name "${r.name}" — kept first definition`);
      continue;
    }
    const idField = tableFieldByName(r.itemTable, "ID");
    const idVal = numericValue(idField?.value);
    const id = idVal ?? 0;

    const groups = stringListFromTable(tableFieldByName(r.itemTable, "Groups")?.value);
    const costTable = tableFieldByName(r.itemTable, "STDCosts")?.value;
    const costs: ProductionCostRef[] = [];
    if (costTable && costTable.type === "TableConstructorExpression") {
      for (const cf of (costTable as TableConstructorExpression).fields as unknown as RawField[]) {
        const ck = fieldKeyName(cf);
        if (!ck) continue;
        costs.push({
          key: ck,
          rawValue: r.file.text.slice(spanOf(cf.value).start, spanOf(cf.value).end).replace(/\s+/g, " ").trim(),
          isTimeToMake: ck === "TimeToMake",
          targetName: null,
        });
      }
    }

    const prodTable = tableFieldByName(r.itemTable, "Production")?.value;
    const recipes: ProductionRecipeRef[] = [];
    if (prodTable && prodTable.type === "TableConstructorExpression") {
      for (const pf of (prodTable as TableConstructorExpression).fields as unknown as RawField[]) {
        const pk = fieldKeyName(pf);
        if (!pk) continue;
        const valTable = pf.value.type === "TableConstructorExpression" ? (pf.value as TableConstructorExpression) : null;
        const addons = stringListFromTable(tableFieldByName(valTable, "WithAddons")?.value);
        recipes.push({
          key: pk,
          addons,
          hasOwnSTDCosts: Boolean(tableFieldByName(valTable, "STDCosts")),
          targetName: null,
          rawValue: r.file.text.slice(spanOf(pf.value).start, spanOf(pf.value).end).replace(/\s+/g, " ").trim(),
        });
      }
    }

    const produces = stringListFromTable(tableFieldByName(r.itemTable, "Produces")?.value).map((s) => ({
      raw: s,
      targetName: null,
    }));

    const item: ProductionItem = {
      name: r.name,
      id,
      className: r.className,
      groups,
      requiresEnergy: costs.some((c) => isEnergyCostKey(c.key)),
      requiresNanites: costs.some((c) => c.key === NANITES_MARKER_NAME),
      sourcePath: r.file.path,
      absPath: r.file.absPath,
      itemTableSpan: spanOf(r.itemTable),
      entryFieldSpan: r.entryFieldSpan,
      costs,
      recipes,
      produces,
      rawLua: r.file.text.slice(spanOf(r.itemTable).start, spanOf(r.itemTable).end),
    };
    byName.set(item.name, item);
    if (item.id !== 0 && !byId.has(item.id)) byId.set(item.id, item);
    items.push(item);
  }

  const resolveName = (ref: string): string | null => {
    const byN = byName.get(ref);
    if (byN) return byN.name;
    if (/^\d+$/.test(ref)) {
      const byI = byId.get(Number(ref));
      if (byI) return byI.name;
    }
    return null;
  };

  for (const item of items) {
    for (const c of item.costs) {
      if (c.isTimeToMake) continue;
      c.targetName = resolveName(c.key);
      if (!c.targetName) errors.push(`${item.name}: STDCosts key "${c.key}" does not match any item/group name or ID`);
    }
    for (const r of item.recipes) {
      r.targetName = resolveName(r.key);
      if (!r.targetName) errors.push(`${item.name}: Production recipe "${r.key}" does not match any item/group name or ID`);
    }
    for (const p of item.produces) {
      p.targetName = resolveName(p.raw);
      if (!p.targetName) errors.push(`${item.name}: Produces value "${p.raw}" does not match any item/group name or ID`);
    }
  }

  items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return { items, errors };
}

export function buildProductionGraph(items: readonly ProductionItem[]): ProductionGraphModel {
  const isHiddenItem = (name: string) => HIDDEN_PRODUCTION_ITEM_NAMES.has(name);
  const visibleItems = items.filter((it) => !isHiddenItem(it.name));
  const byName = new Map(visibleItems.map((it) => [it.name, it]));
  const edgesById = new Map<string, ProductionEdge>();
  let unresolvedCount = 0;

  const addEdge = (from: string, to: string, kind: ProductionLinkKind, origin: string, addons: string[]) => {
    if (from === to || isHiddenItem(from) || isHiddenItem(to)) {
      return;
    }
    if (!byName.has(from) || !byName.has(to)) {
      unresolvedCount++;
      return;
    }
    const id = `${kind}|${from}|${to}`;
    const existing = edgesById.get(id);
    if (existing) {
      if (!existing.origins.includes(origin)) existing.origins.push(origin);
      for (const a of addons) if (!existing.addons.includes(a)) existing.addons.push(a);
      return;
    }
    edgesById.set(id, {
      id,
      from,
      to,
      kind,
      origins: [origin],
      addons: [...addons],
    });
  };

  for (const item of items) {
    for (const c of item.costs) {
      if (c.isTimeToMake || !c.targetName) continue;
      addEdge(c.targetName, item.name, "cost", "STDCosts", []);
    }
    for (const r of item.recipes) {
      if (!r.targetName) continue;
      addEdge(item.name, r.targetName, "production", "Production", r.addons);
    }
    for (const p of item.produces) {
      if (!p.targetName) continue;
      addEdge(item.name, p.targetName, "production", "Produces", []);
    }
  }

  const edges = [...edgesById.values()].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  return { nodes: [...visibleItems], edges, unresolvedCount };
}
