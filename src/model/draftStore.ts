import { encodeLuaFile } from "../lua/encoding";
import { applyPatches } from "../lua/patch";
import {
  buildNumParamsLuaPatches,
  buildStageLuaPatches,
  combineTablePatches,
  deriveNumParamsFromFlags,
  formatFlags,
  formatInt,
  formatNewStageTableLua,
  isStageDraftDirty,
  makeEmptyStageInfo,
  parseFlagsInput,
  removeTableFieldPatch,
  validateStageDraft,
} from "../lua/fieldPatches";
import type { StageDraftValues } from "../lua/fieldPatches";
import type { LoadedFile, QuestDefinition, TextPatch } from "../lua/types";
import { quoteLuaString } from "../lua/patch";
import { buildCsvPatches } from "../data/csv";

export type { StageDraftValues };

export interface FileWriteRequest {
  path: string;
  expectedHash: string;
  newBytes: number[];
}

export interface SavePlan {
  writes: FileWriteRequest[];
  errors: string[];
  changedQuestCount: number;
}

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function questCsvTokens(quest: QuestDefinition): string[] {
  const tokens = new Set<string>();
  if (quest.titleToken) {
    tokens.add(quest.titleToken);
  }
  for (const stage of quest.stages) {
    if (stage.hint?.token) {
      tokens.add(stage.hint.token);
    }
    if (stage.dialogue) {
      for (const d of stage.dialogue) {
        if (d.token) {
          tokens.add(d.token);
        }
      }
    }
  }
  return [...tokens];
}

export class DraftSession {
  private readonly stageDrafts = new Map<string, StageDraftValues[]>();
  private readonly titleTokenDrafts = new Map<string, string>();
  private readonly csvOverrides = new Map<string, string>();

  constructor(private readonly csvOriginal: ReadonlyMap<string, string>) {}

  getStageDrafts(quest: QuestDefinition): StageDraftValues[] {
    let drafts = this.stageDrafts.get(quest.id);
    if (!drafts) {
      drafts = quest.stages.map((stage) => ({
        hintPresent: stage.hint != null,
        hintTokenText: stage.hint?.token ?? "",
        dialogue: (stage.dialogue ?? []).map((d, idx) => ({
          origIndex: idx,
          present: true,
          tokenText: d.token ?? "",
          portraitText: d.portraitZ ? String(d.portraitZ.value) : "0",
        })),
        marker3dText: formatInt(stage.marker3d ? stage.marker3d.value : null),
        iconXText: formatInt(stage.questIcon ? stage.questIcon.x : null),
        iconYText: formatInt(stage.questIcon ? stage.questIcon.y : null),
        riseStateFlagsText: formatFlags(stage.riseStateFlags ? stage.riseStateFlags.values : []),
      }));
      this.stageDrafts.set(quest.id, drafts);
    }
    return drafts;
  }

  private readonly removedStageIndices = new Map<string, Set<number>>();

  private readonly addedStageDrafts = new Map<string, StageDraftValues[]>();

  getAddedStageDrafts(quest: QuestDefinition): StageDraftValues[] {
    let list = this.addedStageDrafts.get(quest.id);
    if (!list) {
      list = [];
      this.addedStageDrafts.set(quest.id, list);
    }
    return list;
  }

  addStageDraft(quest: QuestDefinition): void {
    this.getAddedStageDrafts(quest).push({
      hintPresent: false,
      hintTokenText: "",
      dialogue: [],
      marker3dText: "",
      iconXText: "",
      iconYText: "",
      riseStateFlagsText: "",
    });
  }

  removeAddedStageDraft(quest: QuestDefinition, addedIndex: number): void {
    const list = this.getAddedStageDrafts(quest);
    if (addedIndex >= 0 && addedIndex < list.length) {
      list.splice(addedIndex, 1);
    }
  }

  removeStage(quest: QuestDefinition, stageIndex: number): void {
    let set = this.removedStageIndices.get(quest.id);
    if (!set) {
      set = new Set();
      this.removedStageIndices.set(quest.id, set);
    }
    set.add(stageIndex);
  }

  cancelStageRemoval(quest: QuestDefinition, stageIndex: number): void {
    const set = this.removedStageIndices.get(quest.id);
    if (!set) {
      return;
    }
    set.delete(stageIndex);
    if (set.size === 0) {
      this.removedStageIndices.delete(quest.id);
    }
  }

  isStageRemoved(quest: QuestDefinition, stageIndex: number): boolean {
    return this.removedStageIndices.get(quest.id)?.has(stageIndex) ?? false;
  }

  getTitleTokenDraft(quest: QuestDefinition): string {
    if (!this.titleTokenDrafts.has(quest.id)) {
      this.titleTokenDrafts.set(quest.id, quest.titleToken ?? "");
    }
    return this.titleTokenDrafts.get(quest.id)!;
  }

  setTitleTokenDraft(quest: QuestDefinition, value: string): void {
    this.titleTokenDrafts.set(quest.id, value);
  }

  getCsvText(token: string): string {
    return this.csvOverrides.get(token) ?? this.csvOriginal.get(token) ?? "";
  }

  setCsvText(token: string, value: string): void {
    if ((this.csvOriginal.get(token) ?? "") === value) {
      this.csvOverrides.delete(token);
    } else {
      this.csvOverrides.set(token, value);
    }
  }

  handleTokenFieldChange(oldTokenRaw: string, newTokenRaw: string): void {
    const oldT = oldTokenRaw.trim();
    const newT = newTokenRaw.trim();
    if (newT && newT !== oldT && !this.csvOriginal.has(newT) && !this.csvOverrides.has(newT)) {
      this.csvOverrides.set(newT, this.getCsvText(oldT));
    }
  }

  private flagsChangedInQuest(quest: QuestDefinition, drafts: StageDraftValues[]): boolean {
    const origChanged = quest.stages.some((stage, i) => {
      const orig = stage.riseStateFlags ? stage.riseStateFlags.values : [];
      if (this.isStageRemoved(quest, stage.index)) {
        return orig.length > 0;
      }
      const cur = parseFlagsInput(drafts[i].riseStateFlagsText) ?? orig;
      return !sameNumbers(orig, cur);
    });
    if (origChanged) {
      return true;
    }
    return this.getAddedStageDrafts(quest).some((d) => (parseFlagsInput(d.riseStateFlagsText) ?? []).length > 0);
  }

  getDerivedNumParams(quest: QuestDefinition): number {
    const drafts = this.getStageDrafts(quest);
    const flagLists: number[][] = quest.stages
      .filter((stage) => !this.isStageRemoved(quest, stage.index))
      .map((stage) => {
        const i = stage.index;
        return parseFlagsInput(drafts[i].riseStateFlagsText) ?? (stage.riseStateFlags ? stage.riseStateFlags.values : []);
      });
    for (const d of this.getAddedStageDrafts(quest)) {
      flagLists.push(parseFlagsInput(d.riseStateFlagsText) ?? []);
    }
    return deriveNumParamsFromFlags(flagLists);
  }

  isQuestDirty(quest: QuestDefinition): boolean {
    if (this.getAddedStageDrafts(quest).length > 0) {
      return true;
    }
    if (this.removedStageIndices.get(quest.id)?.size) {
      return true;
    }
    const drafts = this.getStageDrafts(quest);
    for (let i = 0; i < quest.stages.length; i++) {
      if (this.isStageRemoved(quest, quest.stages[i].index)) {
        continue;
      }
      if (isStageDraftDirty(quest.stages[i], drafts[i])) {
        return true;
      }
    }
    if (quest.titleToken !== null && this.getTitleTokenDraft(quest).trim() !== quest.titleToken) {
      return true;
    }
    const related = new Set([...questCsvTokens(quest), ...this.currentReferencedTokens(quest)]);
    for (const token of related) {
      if (this.getCsvText(token) !== (this.csvOriginal.get(token) ?? "")) {
        return true;
      }
    }
    return false;
  }

  currentReferencedTokens(quest: QuestDefinition): string[] {
    const tokens = new Set<string>();
    const titleT = this.getTitleTokenDraft(quest).trim();
    if (titleT) {
      tokens.add(titleT);
    }
    const drafts = this.getStageDrafts(quest);
    quest.stages.forEach((stage, i) => {
      if (this.isStageRemoved(quest, stage.index)) {
        return;
      }
      const ht = drafts[i].hintTokenText.trim();
      if (drafts[i].hintPresent && ht) {
        tokens.add(ht);
      }
      for (const d of drafts[i].dialogue) {
        if (d.present && d.tokenText.trim()) {
          tokens.add(d.tokenText.trim());
        }
      }
    });
    for (const d of this.getAddedStageDrafts(quest)) {
      if (d.hintPresent && d.hintTokenText.trim()) {
        tokens.add(d.hintTokenText.trim());
      }
      for (const rd of d.dialogue) {
        if (rd.present && rd.tokenText.trim()) {
          tokens.add(rd.tokenText.trim());
        }
      }
    }
    return [...tokens];
  }

  private questPrefix(quest: QuestDefinition): string {
    const tm = (quest.titleToken ?? "").match(/^(\d+)_/);
    if (tm) {
      return tm[1];
    }
    const im = quest.id.match(/(\d+)$/);
    return im ? im[1] : quest.id.replace(/\W+/g, "_");
  }

  private allUsedDraftTokens(): Set<string> {
    const used = new Set<string>();
    for (const t of this.titleTokenDrafts.values()) {
      if (t.trim()) used.add(t.trim());
    }
    const collect = (lists: Iterable<StageDraftValues>) => {
      for (const d of lists) {
        if (d.hintPresent && d.hintTokenText.trim()) used.add(d.hintTokenText.trim());
        for (const rd of d.dialogue) {
          if (rd.present && rd.tokenText.trim()) used.add(rd.tokenText.trim());
        }
      }
    };
    for (const arr of this.stageDrafts.values()) collect(arr);
    for (const arr of this.addedStageDrafts.values()) collect(arr);
    return used;
  }

  addReplicaDraftToStage(stageDraft: StageDraftValues, quest: QuestDefinition): void {
    const presentList = stageDraft.dialogue.filter((d) => d.present);
    const last = presentList[presentList.length - 1];
    const portraitDefault =
      last && /^-?\d+$/.test(last.portraitText.trim()) ? last.portraitText.trim() : "0";
    stageDraft.dialogue.push({
      origIndex: null,
      present: true,
      tokenText: this.generateDefaultReplicaToken(stageDraft, quest),
      portraitText: portraitDefault,
    });
  }

  generateDefaultReplicaToken(stageDraft: StageDraftValues, quest: QuestDefinition): string {
    const prefix = this.questPrefix(quest);
    const presentList = stageDraft.dialogue.filter((d) => d.present);

    let speaker = "Leto";
    let maxN = -1;
    for (const d of presentList) {
      const t = d.tokenText.trim();
      const sm = t.match(/^\d+_([A-Za-z0-9]+)_\d+$/);
      if (sm) speaker = sm[1];
      const nm = t.match(/_(\d+)$/);
      if (nm) maxN = Math.max(maxN, Number(nm[1]));
    }

    const used = this.allUsedDraftTokens();
    for (let n = maxN + 1; ; n++) {
      const candidate = `${prefix}_${speaker}_${n}`;
      if (!used.has(candidate) && !this.csvOriginal.has(candidate)) {
        return candidate;
      }
    }
  }

  generateDefaultHintToken(quest: QuestDefinition, allQuests: readonly QuestDefinition[]): string {
    const prefix = this.questPrefix(quest);

    const used = new Set<string>();
    for (const q of allQuests) {
      for (const t of this.currentReferencedTokens(q)) {
        used.add(t);
      }
    }

    const base = `${prefix}_Hint`;
    if (!used.has(base) && !this.csvOriginal.has(base)) {
      return base;
    }
    for (let n = 1; ; n++) {
      const candidate = `${base}_${n}`;
      if (!used.has(candidate) && !this.csvOriginal.has(candidate)) {
        return candidate;
      }
    }
  }

  dirtyQuestIds(quests: readonly QuestDefinition[]): Set<string> {
    const ids = new Set<string>();
    for (const q of quests) {
      if (this.isQuestDirty(q)) {
        ids.add(q.id);
      }
    }
    return ids;
  }

  buildSavePlan(quests: readonly QuestDefinition[], files: readonly LoadedFile[], csvFile: LoadedFile | null): SavePlan {
    const errors: string[] = [];
    const filesByPath = new Map(files.map((f) => [f.path, f]));
    const luaPatches = new Map<string, TextPatch[]>();
    const dirtyQuestIds = this.dirtyQuestIds(quests);

    for (const quest of quests) {
      if (!dirtyQuestIds.has(quest.id)) {
        continue;
      }
      const file = filesByPath.get(quest.sourcePath);
      if (!file) {
        errors.push(`${quest.id}: source file ${quest.sourcePath} not found in loaded files`);
        continue;
      }

      const drafts = this.getStageDrafts(quest);
      const perQuestErrors: string[] = [];
      const titleToken = this.getTitleTokenDraft(quest).trim();
      if (quest.titleToken !== null && titleToken === "") {
        perQuestErrors.push(`${quest.id}: Title TextToken must not be empty`);
      }
      quest.stages.forEach((stage, i) => {
        if (this.isStageRemoved(quest, stage.index)) {
          return;
        }
        const label = `${quest.id} → Stages[${stage.index + 1}]`;
        perQuestErrors.push(...validateStageDraft(stage, drafts[i], label).errors);
      });
      const addedDrafts = this.getAddedStageDrafts(quest);
      addedDrafts.forEach((d, j) => {
        perQuestErrors.push(...validateStageDraft(makeEmptyStageInfo(quest.stages.length + j), d, `${quest.id} → new stage ${j + 1}`).errors);
      });

      if (perQuestErrors.length > 0) {
        errors.push(...perQuestErrors);
        continue;
      }

      const patches: TextPatch[] = [];
      if (quest.titleToken !== null && quest.titleTokenSpan && titleToken !== quest.titleToken) {
        patches.push({ span: quest.titleTokenSpan, text: quoteLuaString(titleToken) });
      }
      const flagsChanged = this.flagsChangedInQuest(quest, drafts);
      const derivedNumParams = this.getDerivedNumParams(quest);

      const stageRemovalPatches: TextPatch[] = [];
      quest.stages.forEach((stage, i) => {
        if (this.isStageRemoved(quest, stage.index)) {
          if (quest.stagesTable) {
            stageRemovalPatches.push(removeTableFieldPatch(file.text, quest.stagesTable, stage.table.span));
          }
          return;
        }
        patches.push(...buildStageLuaPatches(stage, drafts[i], file.text, derivedNumParams));
        if (flagsChanged && drafts[i].hintPresent) {
          patches.push(...buildNumParamsLuaPatches(stage, derivedNumParams, file.text));
        }
      });

      if (quest.stagesTable && (stageRemovalPatches.length > 0 || addedDrafts.length > 0)) {
        const lineEnd = file.text.includes("\r\n") ? "\r\n" : "\n";
        const addedStageLua = addedDrafts.map((d) =>
          formatNewStageTableLua(d, quest.stagesTable!.fieldIndent, lineEnd, derivedNumParams),
        );
        patches.push(
          ...combineTablePatches(file.text, quest.stagesTable, [], stageRemovalPatches, addedStageLua),
        );
      }

      if (patches.length > 0) {
        const existing = luaPatches.get(file.path) ?? [];
        existing.push(...patches);
        luaPatches.set(file.path, existing);
      }
    }

    let csvPatches: TextPatch[] = [];
    const effectiveCsvChanges = new Map(this.csvOverrides);
    const anchorsByToken = new Map<string, string[]>();

    const cleanList = (list: Array<string | null | undefined>): string[] =>
      list.filter((x): x is string => !!x);

    for (const q of quests) {
      if (!dirtyQuestIds.has(q.id)) {
        continue;
      }
      const origTokens = cleanList([
        q.titleToken,
        ...q.stages.map((s) => s.hint?.token),
        ...q.stages.flatMap((s) => (s.dialogue ?? []).map((d) => d.token)),
      ]);
      const ds = this.getStageDrafts(q);
      for (const token of this.currentReferencedTokens(q)) {
        if (!this.csvOriginal.has(token) && !effectiveCsvChanges.has(token)) {
          effectiveCsvChanges.set(token, this.getCsvText(token));
        }
        if (this.csvOriginal.has(token)) {
          continue;
        }
        const stageIdx = q.stages.findIndex(
          (st, i) =>
            !this.isStageRemoved(q, st.index) &&
            ((ds[i].hintPresent && ds[i].hintTokenText.trim() === token) ||
              ds[i].dialogue.some((rd) => rd.present && rd.tokenText.trim() === token)),
        );
        const stageOriginalDlgTokens =
          stageIdx >= 0 ? (q.stages[stageIdx].dialogue ?? []).map((d) => d.token) : [];
        const candidates =
          stageIdx >= 0
            ? cleanList([
                ...stageOriginalDlgTokens,
                q.stages[stageIdx].hint?.token,
                q.titleToken,
                ...origTokens,
              ])
            : cleanList([...q.stages.flatMap((st) => (st.dialogue ?? []).map((d) => d.token)), q.titleToken, ...origTokens]);
        anchorsByToken.set(token, candidates);
      }
    }

    if (effectiveCsvChanges.size > 0) {
      if (!csvFile) {
        errors.push("NarrativeDialogs.csv was not found — cannot save edited texts");
      } else {
        csvPatches = buildCsvPatches(csvFile.text, effectiveCsvChanges, this.csvOriginal, anchorsByToken);
      }
    }

    if (errors.length > 0) {
      return { writes: [], errors, changedQuestCount: dirtyQuestIds.size };
    }

    const writes: FileWriteRequest[] = [];
    for (const [path, patches] of luaPatches) {
      const file = filesByPath.get(path)!;
      const patchedText = applyPatches(file.text, patches);
      if (patchedText !== file.text) {
        writes.push({
          path: file.absPath,
          expectedHash: file.hash,
          newBytes: Array.from(encodeLuaFile({ ...file, text: patchedText })),
        });
      }
    }

    if (csvFile && csvPatches.length > 0) {
      const patchedCsv = applyPatches(csvFile.text, csvPatches);
      if (patchedCsv !== csvFile.text) {
        writes.push({
          path: csvFile.absPath,
          expectedHash: csvFile.hash,
          newBytes: Array.from(encodeLuaFile({ ...csvFile, text: patchedCsv })),
        });
      }
    }

    return { writes, errors: [], changedQuestCount: dirtyQuestIds.size };
  }
}
