import type { QuestStageInfo, SourceSpan, TableContainerInfo, TextPatch } from "./types";
import { quoteLuaString } from "./patch";
import type { TriggerSectionDraft } from "../triggers/triggerDraft";
import { serializeTriggerSectionLua } from "../triggers/triggerDraft";

export function parseFlagsInput(input: string): number[] | null {
  const t = input.trim();
  if (t === "") {
    return [];
  }
  if (!/^\d+(\s*,\s*\d+)*$/.test(t)) {
    return null;
  }
  return t.split(",").map((part) => Number(part.trim()));
}

export function formatFlags(flags: readonly number[]): string {
  return flags.join(", ");
}

export function parseOptionalInt(input: string): number | null | undefined {
  const t = input.trim();
  if (t === "") {
    return null;
  }
  if (!/^-?\d+$/.test(t)) {
    return undefined;
  }
  return Number(t);
}

export function formatInt(value: number | null): string {
  return value === null ? "" : String(value);
}

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function lineStartAt(text: string, pos: number): number {
  const idx = text.lastIndexOf("\n", pos - 1);
  return idx === -1 ? 0 : idx + 1;
}

export function insertRawTableItemsPatch(
  text: string,
  table: TableContainerInfo,
  itemsLua: ReadonlyArray<string>,
): TextPatch {
  if (itemsLua.length === 0) {
    throw new Error("insertRawTableItemsPatch requires at least one item");
  }
  const closeBrace = table.span.end - 1;
  if (table.fieldCount === 0 || !table.lastFieldSpan) {
    const inner = table.isMultiline
      ? `\n${table.fieldIndent}` +
        itemsLua.join(`,\n${table.fieldIndent}`) +
        `,\n${table.closeIndent}`
      : ` ${itemsLua.join(", ")} `;
    return { span: { start: table.span.start + 1, end: closeBrace }, text: inner };
  }

  const lastEnd = table.lastFieldSpan.end;
  if (table.isMultiline) {
    const lines = itemsLua.join(`,\n${table.fieldIndent}`);
    return {
      span: { start: lastEnd, end: closeBrace },
      text: `,\n${table.fieldIndent}${lines},\n${table.closeIndent}`,
    };
  }

  const trailingSpace = text.slice(lastEnd, closeBrace).endsWith(" ") ? " " : "";
  return {
    span: { start: lastEnd, end: closeBrace },
    text: `, ${itemsLua.join(", ")}${trailingSpace}`,
  };
}

export function insertTableFieldsPatch(
  text: string,
  table: TableContainerInfo,
  items: ReadonlyArray<{ name: string; valueLua: string }>,
): TextPatch {
  return insertRawTableItemsPatch(
    text,
    table,
    items.map((it) => `${it.name} = ${it.valueLua}`),
  );
}

export function combineTablePatches(
  text: string,
  table: TableContainerInfo,
  valuePatches: TextPatch[],
  removalPatches: TextPatch[],
  insertItemsLua: readonly string[],
): TextPatch[] {
  if (insertItemsLua.length === 0) {
    return [...valuePatches, ...removalPatches];
  }
  if (removalPatches.length === 0) {
    return [...valuePatches, insertRawTableItemsPatch(text, table, insertItemsLua)];
  }

  const [firstRemoval, ...restRemovals] = [...removalPatches].sort((a, b) => a.span.start - b.span.start);
  const allItems = insertItemsLua;
  const removedSlice = text.slice(firstRemoval.span.start, firstRemoval.span.end);
  const nlMatch = removedSlice.match(/\r\n|\n/);

  let replacementText: string;
  if (table.isMultiline && nlMatch) {
    const lineEnd = nlMatch[0];
    const indent = removedSlice.match(/^[\t ]*/)?.[0] || table.fieldIndent;
    const hadComma = removedSlice.trim().endsWith(",");
    const joined = allItems.map((it) => `${indent}${it}`).join(`,${lineEnd}`);
    replacementText = joined + (hadComma ? "," : "") + lineEnd;
  } else {
    const joined = allItems.join(", ");
    replacementText = removedSlice.trimStart().startsWith(",") ? `, ${joined}` : `${joined}, `;
  }

  return [
    ...valuePatches,
    { span: firstRemoval.span, text: replacementText },
    ...restRemovals,
  ];
}

export function makeEmptyStageInfo(index: number): QuestStageInfo {
  return {
    index,
    table: {
      span: { start: 0, end: 0 },
      fieldCount: 0,
      fieldSpans: [],
      lastFieldSpan: null,
      hasTrailingComma: false,
      fieldIndent: "",
      closeIndent: "",
      isMultiline: true,
    },
    hint: null,
    progressOnSection: {
      section: "ProgressOn",
      sectionTable: null,
      triggersTable: null,
      triggers: [],
      hasDelay: false,
      delayRaw: "",
      delayValueSpan: null,
      delayFieldSpan: null,
      hasCheckModeAnd: false,
      checkModeAndRaw: "",
      checkModeAndValueSpan: null,
      checkModeAndFieldSpan: null,
    },
    dialogue: null,
    dialogueTable: null,
    marker3d: null,
    questIcon: null,
    riseStateFlags: null,
  };
}

export function formatNewStageTableLua(
  draft: StageDraftValues,
  outerIndent: string,
  lineEnd: string,
  derivedNumParams: number,
  catalogIdx?: import("../triggers/triggerCatalog").CatalogIndex,
): string {
  const v = validateStageDraft(makeEmptyStageInfo(0), draft, "New stage");
  if (!v.valid) {
    throw new Error(`Cannot format invalid new stage: ${v.errors.join("; ")}`);
  }

  const lines: string[] = [];
  if (draft.hintPresent) {
    lines.push(`Hint = { TextToken = ${quoteLuaString(draft.hintTokenText.trim())}, NumParams = ${derivedNumParams} }`);
  }
  if (v.iconX !== null && v.iconY !== null) {
    lines.push(`QuestIcon = {0, ${v.iconX}, ${v.iconY}}`);
  }
  if (v.marker3d !== null) {
    lines.push(`Marker3D = ${v.marker3d}`);
  }
  if (v.flags.length > 0) {
    lines.push(`RiseStateFlags = {${formatFlags(v.flags)}}`);
  }
  if (catalogIdx && draft.progressOnTrigger) {
    const hasProgContent =
      draft.progressOnTrigger.filters.some((f) => f.present) ||
      draft.progressOnTrigger.delayText.trim() !== "" ||
      draft.progressOnTrigger.checkModeAnd;
    if (hasProgContent) {
      lines.push(`ProgressOn = ${serializeTriggerSectionLua(draft.progressOnTrigger, outerIndent + "\t", lineEnd, catalogIdx)}`);
    }
  }

  if (lines.length === 0) {
    return "{}";
  }
  const innerIndent = outerIndent + "\t";
  return `{${lineEnd}${innerIndent}${lines.join(`,${lineEnd}${innerIndent}`)},${lineEnd}${outerIndent}}`;
}

export function insertTableFieldPatch(
  text: string,
  table: TableContainerInfo,
  name: string,
  valueLua: string,
): TextPatch {
  return insertTableFieldsPatch(text, table, [{ name, valueLua }]);
}

export function removeTableFieldPatch(
  text: string,
  table: TableContainerInfo,
  fieldSpan: SourceSpan,
): TextPatch {
  const closeBrace = table.span.end - 1;
  if (table.fieldCount <= 1) {
    return { span: { start: table.span.start + 1, end: closeBrace }, text: "" };
  }

  const idx = table.fieldSpans.findIndex((s) => s.start === fieldSpan.start && s.end === fieldSpan.end);
  if (idx === -1) {
    return { span: { start: fieldSpan.start, end: fieldSpan.end }, text: "" };
  }
  const prev = idx > 0 ? table.fieldSpans[idx - 1] : null;
  const next = idx >= 0 && idx < table.fieldSpans.length - 1 ? table.fieldSpans[idx + 1] : null;

  const s = fieldSpan.start;
  const e = fieldSpan.end;
  const ls = lineStartAt(text, s);
  const aloneOnLine = /^[\t ]*$/.test(text.slice(ls, s));

  if (aloneOnLine) {
    let j = e;
    while (text[j] === " " || text[j] === "\t") {
      j++;
    }
    if (text[j] === ",") {
      j++;
      while (text[j] === " " || text[j] === "\t") {
        j++;
      }
    }
    if (text[j] === "\r" || text[j] === "\n") {
      const afterNewline = text[j] === "\r" && text[j + 1] === "\n" ? j + 2 : j + 1;
      if (next) {
        const nextLineStart = lineStartAt(text, next.start);
        if (nextLineStart >= afterNewline) {
          return { span: { start: ls, end: nextLineStart }, text: "" };
        }
      }
      return { span: { start: ls, end: afterNewline }, text: "" };
    }
  }

  if (next) {
    return { span: { start: s, end: next.start }, text: "" };
  }
  if (prev) {
    let c = s - 1;
    while (c > prev.end && (text[c] === " " || text[c] === "\t")) {
      c--;
    }
    if (text[c] === ",") {
      return { span: { start: c, end: e }, text: "" };
    }
  }
  return { span: { start: s, end: e }, text: "" };
}

export interface StageFieldValidation {
  valid: boolean;
  errors: string[];
  flags: number[];
  marker3d: number | null;
  iconX: number | null;
  iconY: number | null;
}

export interface ReplicaDraftValues {
  origIndex: number | null;
  present: boolean;
  tokenText: string;
  portraitText: string;
  portraitSetText: string;
  portraitXText: string;
}

export function isValidPortraitDraft(d: Pick<ReplicaDraftValues, "portraitSetText" | "portraitXText" | "portraitText">): boolean {
  return (
    /^-?\d+$/.test(d.portraitSetText.trim()) &&
    /^-?\d+$/.test(d.portraitXText.trim()) &&
    /^-?\d+$/.test(d.portraitText.trim())
  );
}

export interface StageDraftValues {
  hintPresent: boolean;
  hintTokenText: string;
  dialogue: ReplicaDraftValues[];
  marker3dText: string;
  iconXText: string;
  iconYText: string;
  riseStateFlagsText: string;
  progressOnTrigger: TriggerSectionDraft;
}

export function isValidTokenText(value: string): boolean {
  return value.trim().length > 0;
}

export function validateStageDraft(_stage: QuestStageInfo, draft: StageDraftValues, stageLabel: string): StageFieldValidation {
  const errors: string[] = [];

  const flags = parseFlagsInput(draft.riseStateFlagsText);
  if (flags === null) {
    errors.push(`${stageLabel}: RiseStateFlags must be comma-separated integers (e.g. 0, 1) or empty`);
  }

  const marker = parseOptionalInt(draft.marker3dText);
  if (marker === undefined) {
    errors.push(`${stageLabel}: Marker3D must be an integer or empty`);
  }

  const x = parseOptionalInt(draft.iconXText);
  const y = parseOptionalInt(draft.iconYText);
  if (x === undefined || y === undefined || (x === null) !== (y === null)) {
    errors.push(`${stageLabel}: QuestIcon needs both numbers separated by ':' (or both empty)`);
  }

  if (draft.hintPresent && !isValidTokenText(draft.hintTokenText)) {
    errors.push(`${stageLabel}: Hint TextToken must not be empty`);
  }

  draft.dialogue.forEach((d, j) => {
    if (!d.present) {
      return;
    }
    if (!isValidTokenText(d.tokenText)) {
      errors.push(`${stageLabel}: Replica TextToken ${j + 1} must not be empty`);
    }
    if (!isValidPortraitDraft(d)) {
      errors.push(`${stageLabel}: PortraitIcon must be selected (None is not allowed)`);
    }
  });

  return {
    valid: errors.length === 0,
    errors,
    flags: flags ?? [],
    marker3d: marker ?? null,
    iconX: x ?? null,
    iconY: y ?? null,
  };
}

export function isStageDraftDirty(stage: QuestStageInfo, draft: StageDraftValues): boolean {
  const v = validateStageDraft(stage, draft, "Stage");
  if (!v.valid) {
    return true;
  }
  if (draft.hintPresent !== (stage.hint != null)) {
    return true;
  }
  if (draft.hintPresent && stage.hint?.token != null && draft.hintTokenText.trim() !== stage.hint.token) {
    return true;
  }

  const origDialogue = stage.dialogue ?? [];
  const presentDrafts = draft.dialogue.filter((d) => d.present);
  if (presentDrafts.length !== origDialogue.length) {
    return true;
  }
  for (let k = 0; k < presentDrafts.length; k++) {
    const pd = presentDrafts[k];
    if (pd.origIndex !== k) {
      return true;
    }
    const orig = origDialogue[k];
    if (orig.token !== null && pd.tokenText.trim() !== orig.token) {
      return true;
    }
    if (orig.portraitZ && orig.portraitX && orig.portraitIconset) {
      if (
        !isValidPortraitDraft(pd) ||
        Number(pd.portraitSetText.trim()) !== orig.portraitIconset.value ||
        Number(pd.portraitXText.trim()) !== orig.portraitX.value ||
        Number(pd.portraitText.trim()) !== orig.portraitZ.value
      ) {
        return true;
      }
    } else if (pd.portraitText.trim() !== "") {
      return true;
    }
  }
  const origMarker = stage.marker3d ? stage.marker3d.value : null;
  if (v.marker3d !== origMarker) {
    return true;
  }
  const origFlags = stage.riseStateFlags ? stage.riseStateFlags.values : [];
  if (!sameNumbers(v.flags, origFlags)) {
    return true;
  }
  const origX = stage.questIcon ? stage.questIcon.x : null;
  const origY = stage.questIcon ? stage.questIcon.y : null;
  if (v.iconX !== origX || v.iconY !== origY) {
    return true;
  }
  return false;
}

export function deriveNumParamsFromFlags(stageFlags: ReadonlyArray<readonly number[]>): number {
  let maxFlag = -1;
  for (const flags of stageFlags) {
    for (const f of flags) {
      if (f > maxFlag) {
        maxFlag = f;
      }
    }
  }
  return maxFlag + 1;
}

export function buildStageLuaPatches(
  stage: QuestStageInfo,
  draft: StageDraftValues,
  fileText: string,
  derivedNumParams = 0,
  extraInsertFields: ReadonlyArray<{ name: string; valueLua: string }> = [],
  extraRemoveFieldSpans: ReadonlyArray<SourceSpan> = [],
): TextPatch[] {
  const v = validateStageDraft(stage, draft, "Stage");
  if (!v.valid) {
    throw new Error(`Cannot build patches for invalid stage draft: ${v.errors.join("; ")}`);
  }

  const valuePatches: TextPatch[] = [];
  const removalPatches: TextPatch[] = [];
  const toInsert: Array<{ name: string; valueLua: string }> = [...extraInsertFields];

  if (!draft.hintPresent && stage.hint) {
    removalPatches.push(removeTableFieldPatch(fileText, stage.table, stage.hint.fieldSpan));
  }
  if (draft.hintPresent && !stage.hint) {
    const token = draft.hintTokenText.trim();
    toInsert.push({
      name: "Hint",
      valueLua: `{ TextToken = ${quoteLuaString(token)}, NumParams = ${derivedNumParams} }`,
    });
  }

  if (
    draft.hintPresent &&
    stage.hint?.tokenSpan &&
    stage.hint.token !== null &&
    draft.hintTokenText.trim() !== stage.hint.token
  ) {
    valuePatches.push({ span: stage.hint.tokenSpan, text: quoteLuaString(draft.hintTokenText.trim()) });
  }

  const dlgValuePatches: TextPatch[] = [];
  const dlgRemovalPatches: TextPatch[] = [];
  const newReplicaItemsLua: string[] = [];

  const portraitTripleLua = (d: Pick<ReplicaDraftValues, "portraitSetText" | "portraitXText" | "portraitText">) =>
    `{${Number(d.portraitSetText.trim())}, ${Number(d.portraitXText.trim())}, ${Number(d.portraitText.trim())}}`;

  const replicaItemLua = (d: ReplicaDraftValues) =>
    `{ TextToken = ${quoteLuaString(d.tokenText.trim())}, PortraitIcon = ${portraitTripleLua(d)} }`;

  for (const d of draft.dialogue) {
    if (d.origIndex === null) {
      if (d.present) {
        newReplicaItemsLua.push(replicaItemLua(d));
      }
      continue;
    }
    if (!stage.dialogue) {
      continue;
    }
    const orig = stage.dialogue[d.origIndex];
    if (!orig) {
      continue;
    }
    if (!d.present) {
      if (stage.dialogueTable) {
        dlgRemovalPatches.push(removeTableFieldPatch(fileText, stage.dialogueTable, orig.fieldSpan));
      }
    } else {
      const t = d.tokenText.trim();
      if (orig.tokenSpan && orig.token !== null && t !== orig.token) {
        dlgValuePatches.push({ span: orig.tokenSpan, text: quoteLuaString(t) });
      }
      if (!orig.portraitValueSpan) {
        dlgValuePatches.push(insertTableFieldPatch(fileText, orig.itemTable, "PortraitIcon", portraitTripleLua(d)));
      } else if (orig.portraitIconset && orig.portraitX && orig.portraitZ) {
        if (Number(d.portraitSetText.trim()) !== orig.portraitIconset.value) {
          dlgValuePatches.push({ span: orig.portraitIconset.span, text: String(Number(d.portraitSetText.trim())) });
        }
        if (Number(d.portraitXText.trim()) !== orig.portraitX.value) {
          dlgValuePatches.push({ span: orig.portraitX.span, text: String(Number(d.portraitXText.trim())) });
        }
        if (Number(d.portraitText.trim()) !== orig.portraitZ.value) {
          dlgValuePatches.push({ span: orig.portraitZ.span, text: String(Number(d.portraitText.trim())) });
        }
      } else {
        dlgValuePatches.push({ span: orig.portraitValueSpan, text: portraitTripleLua(d) });
      }
    }
  }

  if (v.marker3d !== (stage.marker3d ? stage.marker3d.value : null)) {
    if (v.marker3d !== null) {
      if (stage.marker3d) {
        valuePatches.push({ span: stage.marker3d.valueSpan, text: String(v.marker3d) });
      } else {
        toInsert.push({ name: "Marker3D", valueLua: String(v.marker3d) });
      }
    } else if (stage.marker3d) {
      removalPatches.push(removeTableFieldPatch(fileText, stage.table, stage.marker3d.fieldSpan));
    }
  }

  if (v.iconX !== (stage.questIcon ? stage.questIcon.x : null) || v.iconY !== (stage.questIcon ? stage.questIcon.y : null)) {
    if (v.iconX !== null && v.iconY !== null) {
      if (stage.questIcon) {
        if (stage.questIcon.x !== v.iconX) {
          valuePatches.push({ span: stage.questIcon.xSpan, text: String(v.iconX) });
        }
        if (stage.questIcon.y !== v.iconY) {
          valuePatches.push({ span: stage.questIcon.ySpan, text: String(v.iconY) });
        }
      } else {
        toInsert.push({ name: "QuestIcon", valueLua: `{0, ${v.iconX}, ${v.iconY}}` });
      }
    } else if (stage.questIcon) {
      removalPatches.push(removeTableFieldPatch(fileText, stage.table, stage.questIcon.fieldSpan));
    }
  }

  const origFlags = stage.riseStateFlags ? stage.riseStateFlags.values : [];
  if (!sameNumbers(v.flags, origFlags)) {
    if (v.flags.length > 0) {
      const lua = `{${formatFlags(v.flags)}}`;
      if (stage.riseStateFlags) {
        valuePatches.push({ span: stage.riseStateFlags.tableSpan, text: lua });
      } else {
        toInsert.push({ name: "RiseStateFlags", valueLua: lua });
      }
    } else if (stage.riseStateFlags) {
      removalPatches.push(removeTableFieldPatch(fileText, stage.table, stage.riseStateFlags.fieldSpan));
    }
  }

  let dialogueTablePatches: TextPatch[] = [];
  if (stage.dialogueTable) {
    dialogueTablePatches = combineTablePatches(
      fileText,
      stage.dialogueTable,
      dlgValuePatches,
      dlgRemovalPatches,
      newReplicaItemsLua,
    );
  } else if (newReplicaItemsLua.length > 0) {
    const lineEnd = fileText.includes("\r\n") ? "\r\n" : "\n";
    const innerIndent = stage.table.fieldIndent + "\t";
    const valueLua = `{${lineEnd}${innerIndent}${newReplicaItemsLua.join(`,${lineEnd}${innerIndent}`)},${lineEnd}${stage.table.fieldIndent}}`;
    toInsert.push({ name: "Dialogue", valueLua });
  }

  for (const span of extraRemoveFieldSpans) {
    removalPatches.push(removeTableFieldPatch(fileText, stage.table, span));
  }

  const stagePatches = combineTablePatches(
    fileText,
    stage.table,
    valuePatches,
    removalPatches,
    toInsert.map((it) => `${it.name} = ${it.valueLua}`),
  );
  return [...stagePatches, ...dialogueTablePatches];
}

export function buildNumParamsLuaPatches(
  stage: QuestStageInfo,
  derivedNumParams: number,
  fileText: string,
): TextPatch[] {
  if (!stage.hint || stage.hint.numParams === derivedNumParams) {
    return [];
  }
  if (stage.hint.numParamsSpan) {
    return [{ span: stage.hint.numParamsSpan, text: String(derivedNumParams) }];
  }
  return [insertTableFieldPatch(fileText, stage.hint.hintTable, "NumParams", String(derivedNumParams))];
}
