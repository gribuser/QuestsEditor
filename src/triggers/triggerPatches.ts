import { quoteLuaString } from "../lua/patch";
import {
  combineTablePatches,
  removeTableFieldPatch,
} from "../lua/fieldPatches";
import type { QuestDefinition, TextPatch, TriggerSectionInfo } from "../lua/types";
import type { CatalogIndex } from "./triggerCatalog";
import { triggerSectionDraftEqual, type TriggerSectionDraft } from "./triggerDraft";
import { isFilterDraftModified, serializeTriggerValueLua } from "./triggerDraft";
import { defaultSectionDraftFromInfo } from "./triggerDraft";

export function sectionTriggerDraftDiffersFromInfo(
  info: TriggerSectionInfo,
  draft: TriggerSectionDraft,
  fileText: string,
  catalogIdx: CatalogIndex,
): boolean {
  const baseline = defaultSectionDraftFromInfo(info, fileText, catalogIdx);
  return !triggerSectionDraftEqual(draft, baseline);
}

function filterKeyLua(eventName: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(eventName)) {
    return `[P2PDOM.GameProgressEvents.${eventName}]`;
  }
  return `[${quoteLuaString(eventName)}]`;
}

function formatTriggersTableLua(
  filters: ReadonlyArray<{ eventName: string; value: import("./triggerDraft").TriggerValueDraft }>,
  outerIndent: string,
  lineEnd: string,
  catalogIdx: CatalogIndex,
): string {
  const present = filters;
  const innerIndent = outerIndent + "\t";
  if (present.length === 0) {
    return "{}";
  }
  const entries = present.map((f) => {
    return `${filterKeyLua(f.eventName)} = ${serializeTriggerValueLua(f.value, catalogIdx)}`;
  });
  return `{${lineEnd}${innerIndent}${entries.join(`,${lineEnd}${innerIndent}`)},${lineEnd}${outerIndent}}`;
}

function formatSectionTableLua(
  draft: TriggerSectionDraft,
  outerIndent: string,
  lineEnd: string,
  catalogIdx: CatalogIndex,
): string {
  const innerIndent = outerIndent + "\t";
  const parts: string[] = [];
  const presentFilters = draft.filters.filter((f) => f.present);
  if (presentFilters.length > 0) {
    parts.push(`Triggers = ${formatTriggersTableLua(presentFilters, innerIndent, lineEnd, catalogIdx)}`);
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

export function buildQuestTriggerLuaPatches(
  quest: QuestDefinition,
  sectionDrafts: { StartedOn: TriggerSectionDraft; ProgressOn: TriggerSectionDraft },
  fileText: string,
  catalogIdx: CatalogIndex,
): TextPatch[] {
  const lineEnd = fileText.includes("\r\n") ? "\r\n" : "\n";
  const allPatches: TextPatch[] = [];
  const branchInserts: string[] = [];

  for (const secName of ["StartedOn", "ProgressOn"] as const) {
    const secInfo = quest.triggerSections[secName];
    const draft = sectionDrafts[secName];
    const baseline = defaultSectionDraftFromInfo(secInfo, fileText, catalogIdx);
    if (triggerSectionDraftEqual(draft, baseline)) {
      continue;
    }

    if (!secInfo.sectionTable) {
      const anyPresent = draft.filters.some((f) => f.present);
      if (anyPresent || draft.delayText.trim() || draft.checkModeAnd) {
        branchInserts.push(`${secName} = ${formatSectionTableLua(draft, quest.branchTableInfo.fieldIndent, lineEnd, catalogIdx)}`);
      }
      continue;
    }

    const secValuePatches: TextPatch[] = [];
    const secRemovalPatches: TextPatch[] = [];
    const secInsertLua: string[] = [];

    if (draft.delayText.trim() !== baseline.delayText.trim()) {
      const dText = draft.delayText.trim();
      if (dText !== "") {
        if (secInfo.hasDelay && secInfo.delayValueSpan) {
          secValuePatches.push({ span: secInfo.delayValueSpan, text: dText });
        } else {
          secInsertLua.push(`Delay = ${dText}`);
        }
      } else if (secInfo.hasDelay && secInfo.delayFieldSpan) {
        secRemovalPatches.push(removeTableFieldPatch(fileText, secInfo.sectionTable, secInfo.delayFieldSpan));
      }
    }

    if (draft.checkModeAnd !== baseline.checkModeAnd) {
      if (secInfo.hasCheckModeAnd && secInfo.checkModeAndValueSpan) {
        secValuePatches.push({ span: secInfo.checkModeAndValueSpan, text: draft.checkModeAnd ? "true" : "false" });
      } else if (draft.checkModeAnd) {
        secInsertLua.push("CheckModeAND = true");
      }
    }

    let innerTriggersPatches: TextPatch[] = [];
    if (secInfo.triggersTable) {
      const trValuePatches: TextPatch[] = [];
      const trRemovalPatches: TextPatch[] = [];
      const trInsertItems: string[] = [];

      const byOrig = new Map<number, (typeof draft.filters)[number]>();
      for (const f of draft.filters) {
        if (f.origIndex !== null) {
          byOrig.set(f.origIndex, f);
        }
      }

      secInfo.triggers.forEach((orig, i) => {
        const d = byOrig.get(i);
        if (!d || !d.present) {
          trRemovalPatches.push(removeTableFieldPatch(fileText, secInfo.triggersTable!, orig.entrySpan));
          return;
        }
        if (isFilterDraftModified(d)) {
          trValuePatches.push({
            span: orig.entrySpan,
            text: `${filterKeyLua(d.eventName)} = ${serializeTriggerValueLua(d.value, catalogIdx)}`,
          });
        }
      });

      for (const d of draft.filters) {
        if (d.origIndex === null && d.present) {
          trInsertItems.push(`${filterKeyLua(d.eventName)} = ${serializeTriggerValueLua(d.value, catalogIdx)}`);
        }
      }

      if (trValuePatches.length || trRemovalPatches.length || trInsertItems.length) {
        innerTriggersPatches = combineTablePatches(
          fileText,
          secInfo.triggersTable,
          trValuePatches,
          trRemovalPatches,
          trInsertItems,
        );
      }
    } else {
      const presentFilters = draft.filters.filter((f) => f.present);
      if (presentFilters.length > 0) {
        const trLua = formatTriggersTableLua(presentFilters, secInfo.sectionTable.fieldIndent, lineEnd, catalogIdx);
        secInsertLua.push(`Triggers = ${trLua}`);
      }
    }

    const secOuterPatches = combineTablePatches(
      fileText,
      secInfo.sectionTable,
      secValuePatches,
      secRemovalPatches,
      secInsertLua,
    );
    allPatches.push(...secOuterPatches, ...innerTriggersPatches);
  }

  if (branchInserts.length > 0) {
    allPatches.push(
      ...combineTablePatches(fileText, quest.branchTableInfo, [], [], branchInserts),
    );
  }

  return allPatches;
}

export function sectionHasPresentFilters(draft: TriggerSectionDraft): boolean {
  return draft.filters.some((f) => f.present);
}

