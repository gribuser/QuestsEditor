import { combineTablePatches, removeTableFieldPatch } from "../lua/fieldPatches";
import type { QuestDefinition, TextPatch, TriggerSectionInfo } from "../lua/types";
import type { CatalogIndex } from "./triggerCatalog";
import {
  defaultSectionDraftFromInfo,
  isFilterDraftModified,
  serializeTriggerSectionLua,
  serializeTriggerValueLua,
  triggerFilterKeyLua,
  serializeTriggersSubTableLua,
  triggerSectionDraftEqual,
  type TriggerSectionDraft,
} from "./triggerDraft";

export interface SectionPatchResult {
  patches: TextPatch[];
  insertField?: { name: string; valueLua: string };
}

export function sectionTriggerDraftDiffersFromInfo(
  info: TriggerSectionInfo,
  draft: TriggerSectionDraft,
  fileText: string,
  catalogIdx: CatalogIndex,
): boolean {
  const baseline = defaultSectionDraftFromInfo(info, fileText, catalogIdx);
  return !triggerSectionDraftEqual(draft, baseline);
}

/**
 * Reusable minimal patches for ONE trigger section (branch StartedOn/ProgressOn OR stage ProgressOn).
 * - When sectionTable exists: returned patches are strictly interior to info.sectionTable (safe to merge with outer parent table patches).
 * - When sectionTable is missing: returns insertField for caller to insert into parent table via its combineTablePatches pass.
 */
export function buildTriggerSectionLuaPatches(
  info: TriggerSectionInfo,
  draft: TriggerSectionDraft,
  fileText: string,
  catalogIdx: CatalogIndex,
  parentFieldIndent = "\t\t",
): SectionPatchResult {
  if (!sectionTriggerDraftDiffersFromInfo(info, draft, fileText, catalogIdx)) {
    return { patches: [] };
  }

  if (!info.sectionTable) {
    const hasContent =
      draft.filters.some((f) => f.present) ||
      draft.delayText.trim() !== "" ||
      draft.checkModeAnd;
    if (!hasContent) {
      return { patches: [] };
    }
    const lineEnd = fileText.includes("\r\n") ? "\r\n" : "\n";
    const valueLua = serializeTriggerSectionLua(draft, parentFieldIndent, lineEnd, catalogIdx);
    return { patches: [], insertField: { name: info.section, valueLua } };
  }

  const sectionValuePatches: TextPatch[] = [];
  const sectionRemovals: TextPatch[] = [];
  const sectionInserts: string[] = [];
  let innerTriggersPatches: TextPatch[] = [];

  if (draft.delayText.trim() !== info.delayRaw.trim() || (!info.hasDelay && draft.delayText.trim() !== "")) {
    const dText = draft.delayText.trim();
    if (dText !== "") {
      if (info.hasDelay && info.delayValueSpan) {
        sectionValuePatches.push({ span: info.delayValueSpan, text: dText });
      } else {
        sectionInserts.push(`Delay = ${dText}`);
      }
    } else if (info.hasDelay && info.delayFieldSpan) {
      sectionRemovals.push(removeTableFieldPatch(fileText, info.sectionTable, info.delayFieldSpan));
    }
  }

  const baseCme = info.hasCheckModeAnd && info.checkModeAndRaw.trim() === "true";
  if (draft.checkModeAnd !== baseCme) {
    if (info.hasCheckModeAnd && info.checkModeAndValueSpan) {
      sectionValuePatches.push({ span: info.checkModeAndValueSpan, text: draft.checkModeAnd ? "true" : "false" });
    } else if (draft.checkModeAnd) {
      sectionInserts.push("CheckModeAND = true");
    }
  }

  if (info.triggersTable) {
    const trValuePatches: TextPatch[] = [];
    const trRemovals: TextPatch[] = [];
    const trInserts: string[] = [];

    const byOrig = new Map<number, TriggerSectionDraft["filters"][number]>();
    for (const f of draft.filters) {
      if (f.origIndex !== null) byOrig.set(f.origIndex, f);
    }

    info.triggers.forEach((orig, i) => {
      const d = byOrig.get(i);
      if (!d || !d.present) {
        trRemovals.push(removeTableFieldPatch(fileText, info.triggersTable!, orig.entrySpan));
        return;
      }
      if (isFilterDraftModified(d)) {
        trValuePatches.push({
          span: orig.entrySpan,
          text: `${triggerFilterKeyLua(d.eventName)} = ${serializeTriggerValueLua(d.value, catalogIdx)}`,
        });
      }
    });

    for (const d of draft.filters) {
      if (d.origIndex === null && d.present) {
        trInserts.push(`${triggerFilterKeyLua(d.eventName)} = ${serializeTriggerValueLua(d.value, catalogIdx)}`);
      }
    }

    if (trValuePatches.length || trRemovals.length || trInserts.length) {
      innerTriggersPatches = combineTablePatches(fileText, info.triggersTable, trValuePatches, trRemovals, trInserts);
    }
  } else {
    const present = draft.filters.filter((f) => f.present);
    if (present.length > 0) {
      const lineEnd = fileText.includes("\r\n") ? "\r\n" : "\n";
      const trLua = serializeTriggersSubTableLua(present, info.sectionTable.fieldIndent, lineEnd, catalogIdx);
      sectionInserts.push(`Triggers = ${trLua}`);
    }
  }

  const outerSecPatches = combineTablePatches(
    fileText,
    info.sectionTable,
    sectionValuePatches,
    sectionRemovals,
    sectionInserts,
  );

  return { patches: [...outerSecPatches, ...innerTriggersPatches] };
}

export function buildQuestTriggerLuaPatches(
  quest: QuestDefinition,
  sectionDrafts: { StartedOn: TriggerSectionDraft; ProgressOn: TriggerSectionDraft },
  fileText: string,
  catalogIdx: CatalogIndex,
): TextPatch[] {
  const out: TextPatch[] = [];
  const branchInsertItems: string[] = [];

  for (const secName of ["StartedOn", "ProgressOn"] as const) {
    const res = buildTriggerSectionLuaPatches(
      quest.triggerSections[secName],
      sectionDrafts[secName],
      fileText,
      catalogIdx,
      quest.branchTableInfo.fieldIndent,
    );
    out.push(...res.patches);
    if (res.insertField) {
      branchInsertItems.push(`${res.insertField.name} = ${res.insertField.valueLua}`);
    }
  }

  if (branchInsertItems.length > 0) {
    out.push(...combineTablePatches(fileText, quest.branchTableInfo, [], [], branchInsertItems));
  }

  return out;
}
