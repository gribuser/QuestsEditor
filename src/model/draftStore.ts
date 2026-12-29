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
  parseOptionalInt,
  removeTableFieldPatch,
  isValidPortraitDraft,
  validateStageDraft,
} from "../lua/fieldPatches";
import { extractQuestsFromLua } from "../lua/parseQuests";
import {
  buildInitialQuestAssignmentLua,
  defaultQuestTokenBase,
  serializeNewQuestAssignmentLua,
  type NewQuestStageLuaInput,
} from "../lua/newQuestTemplate";
import type { StageDraftValues } from "../lua/fieldPatches";
import type { LoadedFile, QuestDefinition, QuestStageInfo, TextPatch } from "../lua/types";
import { quoteLuaString } from "../lua/patch";
import { buildCsvPatches } from "../data/csv";
import { normalizeEditorText } from "../data/textNewlines";
import { buildPoPatches, type PoLanguageSource } from "../po/poFile";
import { buildCatalogIndex, type CatalogIndex, type CatalogItem } from "../triggers/triggerCatalog";
import {
  defaultSectionDraftFromInfo,
  serializeTriggerSectionLua,
  triggerSectionDraftEqual,
  type TriggerSectionDraft,
  validateTriggerSectionDraft,
} from "../triggers/triggerDraft";
import { buildQuestTriggerLuaPatches, buildTriggerSectionLuaPatches, sectionTriggerDraftDiffersFromInfo } from "../triggers/triggerPatches";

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
  plannedTexts: Map<string, string>;
}

interface SessionSnapshot {
  stageDrafts: Map<string, StageDraftValues[]>;
  addedStageDrafts: Map<string, StageDraftValues[]>;
  removedStageIndices: Map<string, Set<number>>;
  titleTokenDrafts: Map<string, string>;
  csvOverrides: Map<string, string>;
  poOverrides: Map<string, Map<string, string>>;
  sectionTriggerDrafts: Map<string, { StartedOn: TriggerSectionDraft; ProgressOn: TriggerSectionDraft }>;
  addedQuests: Map<string, QuestDefinition>;
  addedQuestFiles: Map<string, LoadedFile>;
  questNames: string[];
}

function defaultStageDrafts(quest: QuestDefinition, catalogIdx: CatalogIndex): StageDraftValues[] {
  return quest.stages.map((stage) => ({
    progressOnTrigger: defaultSectionDraftFromInfo(stage.progressOnSection, quest.sourceText, catalogIdx),
    hintPresent: stage.hint != null,
    hintTokenText: stage.hint?.token ?? "",
    dialogue: (stage.dialogue ?? []).map((d, idx) => ({
      origIndex: idx,
      present: true,
      tokenText: d.token ?? "",
      portraitText: d.portraitZ ? String(d.portraitZ.value) : "",
      portraitSetText: d.portraitIconset ? String(d.portraitIconset.value) : "5",
      portraitXText: d.portraitX ? String(d.portraitX.value) : "0",
    })),
    marker3dText: formatInt(stage.marker3d ? stage.marker3d.value : null),
    iconXText: formatInt(stage.questIcon ? stage.questIcon.x : null),
    iconYText: formatInt(stage.questIcon ? stage.questIcon.y : null),
    riseStateFlagsText: formatFlags(stage.riseStateFlags ? stage.riseStateFlags.values : []),
  }));
}

function stringSetEqual(a: Set<number>, b: Set<number>): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

function stageDraftsEqual(a: StageDraftValues, b: StageDraftValues, includeProgressOn = true): boolean {
  if (
    (includeProgressOn && !triggerSectionDraftEqual(a.progressOnTrigger, b.progressOnTrigger)) ||
    a.hintPresent !== b.hintPresent ||
    a.hintTokenText !== b.hintTokenText ||
    a.marker3dText !== b.marker3dText ||
    a.iconXText !== b.iconXText ||
    a.iconYText !== b.iconYText ||
    a.riseStateFlagsText !== b.riseStateFlagsText ||
    a.dialogue.length !== b.dialogue.length
  ) {
    return false;
  }
  for (let i = 0; i < a.dialogue.length; i++) {
    const da = a.dialogue[i];
    const db = b.dialogue[i];
    if (
      da.origIndex !== db.origIndex ||
      da.present !== db.present ||
      da.tokenText !== db.tokenText ||
      da.portraitText !== db.portraitText ||
      da.portraitSetText !== db.portraitSetText ||
      da.portraitXText !== db.portraitXText
    ) {
      return false;
    }
  }
  return true;
}

function stageDraftArrayEqual(a: StageDraftValues[], b: StageDraftValues[], skipFirstTrigger = false): boolean {
  return a.length === b.length && a.every((d, i) => stageDraftsEqual(d, b[i], skipFirstTrigger && i === 0 ? false : true));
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
  private stageDrafts = new Map<string, StageDraftValues[]>();
  private titleTokenDrafts = new Map<string, string>();
  private csvOverrides = new Map<string, string>();

  private lastSavedStageDrafts = new Map<string, StageDraftValues[]>();
  private lastSavedAddedStages = new Map<string, StageDraftValues[]>();
  private lastSavedRemovedIndices = new Map<string, Set<number>>();
  private lastSavedTitleTokens = new Map<string, string>();
  private lastSavedCsvTexts: Map<string, string>;
  private lastWrittenText = new Map<string, string>();

  private past: SessionSnapshot[] = [];
  private future: SessionSnapshot[] = [];
  private lastInputKey: string | null = null;
  private lastInputTime = 0;

  private poOverrides = new Map<string, Map<string, string>>();
  private lastSavedPoTexts = new Map<string, Map<string, string>>();
  private sectionTriggerDrafts = new Map<string, { StartedOn: TriggerSectionDraft; ProgressOn: TriggerSectionDraft }>();
  private lastSavedSectionTriggers = new Map<string, { StartedOn: TriggerSectionDraft; ProgressOn: TriggerSectionDraft }>();
  private readonly catalogIdx: CatalogIndex;
  private readonly questNameSet: Set<string>;
  private readonly filesBySourcePath = new Map<string, LoadedFile>();

  private readonly csvOriginal: ReadonlyMap<string, string>;

  constructor(
    csvOriginal: ReadonlyMap<string, string>,
    private readonly poSources: Map<string, PoLanguageSource> = new Map(),
    triggerOptions: { catalog?: CatalogItem[]; questNames?: string[]; files?: LoadedFile[] } = {},
  ) {
    this.csvOriginal = new Map([...csvOriginal].map(([k, v]) => [k, normalizeEditorText(v)]));
    this.catalogIdx = buildCatalogIndex(triggerOptions.catalog ?? []);
    this.questNameSet = new Set(["Bootstrap", ...(triggerOptions.questNames ?? [])]);
    for (const f of triggerOptions.files ?? []) {
      this.filesBySourcePath.set(f.path, f);
    }
    this.lastSavedCsvTexts = new Map(this.csvOriginal);
    for (const [lang, src] of this.poSources) {
      this.lastSavedPoTexts.set(lang, this.baselinePoMap(src));
    }
  }

  private baselinePoMap(src: PoLanguageSource): Map<string, string> {
    const m = new Map<string, string>();
    for (const [token, entry] of src.parsed.entries) {
      m.set(token, normalizeEditorText(entry.msgstr));
    }
    return m;
  }

  private poBaselineText(lang: string, token: string): string {
    const raw = this.poSources.get(lang)?.parsed.entries.get(token)?.msgstr;
    return raw !== undefined ? normalizeEditorText(raw) : "";
  }

  getTriggerSectionDraft(quest: QuestDefinition, section: "StartedOn" | "ProgressOn"): TriggerSectionDraft {
    return this.getTriggerSections(quest)[section];
  }

  private getTriggerSections(quest: QuestDefinition): { StartedOn: TriggerSectionDraft; ProgressOn: TriggerSectionDraft } {
    let entry = this.sectionTriggerDrafts.get(quest.id);
    if (!entry) {
      const fileText = quest.sourceText;
      entry = {
        StartedOn: defaultSectionDraftFromInfo(quest.triggerSections.StartedOn, fileText, this.catalogIdx),
        ProgressOn: defaultSectionDraftFromInfo(quest.triggerSections.ProgressOn, fileText, this.catalogIdx),
      };
      this.sectionTriggerDrafts.set(quest.id, entry);
    }
    return entry;
  }

  private getBaselineTriggerSections(quest: QuestDefinition): { StartedOn: TriggerSectionDraft; ProgressOn: TriggerSectionDraft } {
    const fileText = quest.sourceText;
    return {
      StartedOn: defaultSectionDraftFromInfo(quest.triggerSections.StartedOn, fileText, this.catalogIdx),
      ProgressOn: defaultSectionDraftFromInfo(quest.triggerSections.ProgressOn, fileText, this.catalogIdx),
    };
  }

  getTriggerValidationContext() {
    return { questNames: this.questNameSet, catalogIdx: this.catalogIdx };
  }

  listPoSources(): PoLanguageSource[] {
    return [...this.poSources.values()];
  }

  getPoText(lang: string, token: string): string {
    return this.poOverrides.get(lang)?.get(token) ?? this.poBaselineText(lang, token);
  }

  setPoText(lang: string, token: string, value: string): void {
    value = normalizeEditorText(value);
    let m = this.poOverrides.get(lang);
    if (value === this.poBaselineText(lang, token)) {
      if (m) {
        m.delete(token);
        if (m.size === 0) this.poOverrides.delete(lang);
      }
      return;
    }
    if (!m) {
      m = new Map();
      this.poOverrides.set(lang, m);
    }
    m.set(token, value);
  }

  getTextForLang(lang: string, token: string): string {
    return lang === "en" ? this.getCsvText(token) : this.getPoText(lang, token);
  }

  setTextForLang(lang: string, token: string, value: string): void {
    if (lang === "en") {
      this.setCsvText(token, value);
    } else {
      this.setPoText(lang, token, value);
    }
  }

  private ensureLastSavedFor(quest: QuestDefinition): void {
    if (!this.lastSavedStageDrafts.has(quest.id)) {
      this.lastSavedStageDrafts.set(quest.id, defaultStageDrafts(quest, this.catalogIdx));
    }
    if (!this.lastSavedAddedStages.has(quest.id)) {
      this.lastSavedAddedStages.set(quest.id, []);
    }
    if (!this.lastSavedRemovedIndices.has(quest.id)) {
      this.lastSavedRemovedIndices.set(quest.id, new Set());
    }
    if (!this.lastSavedTitleTokens.has(quest.id)) {
      this.lastSavedTitleTokens.set(quest.id, quest.titleToken ?? "");
    }
    if (!this.lastSavedSectionTriggers.has(quest.id)) {
      this.lastSavedSectionTriggers.set(quest.id, this.getBaselineTriggerSections(quest));
    }
  }

  getStageDrafts(quest: QuestDefinition): StageDraftValues[] {
    let drafts = this.stageDrafts.get(quest.id);
    if (!drafts) {
      drafts = defaultStageDrafts(quest, this.catalogIdx);
      this.stageDrafts.set(quest.id, drafts);
    }
    return drafts;
  }

  private removedStageIndices = new Map<string, Set<number>>();

  private addedStageDrafts = new Map<string, StageDraftValues[]>();
  private addedQuests = new Map<string, QuestDefinition>();
  private addedQuestFiles = new Map<string, LoadedFile>();
  private lastSavedAddedQuestIds = new Set<string>();

  getAddedQuestDefinitions(): QuestDefinition[] {
    return [...this.addedQuests.values()];
  }

  isAddedQuestId(id: string): boolean {
    return this.addedQuests.has(id);
  }

  getAllSourceFiles(files: readonly LoadedFile[]): LoadedFile[] {
    const out = [...files];
    for (const f of this.addedQuestFiles.values()) {
      if (!out.some((x) => x.path === f.path)) {
        out.push(f);
      }
    }
    return out;
  }

  getCsvSnapshot(): Map<string, string> {
    const m = new Map(this.csvOriginal);
    for (const k of this.csvOverrides.keys()) {
      m.set(k, this.getCsvText(k));
    }
    return m;
  }

  createQuestDraft(opts: {
    id: string;
    targetFile: LoadedFile;
    isNewFile: boolean;
    startedOnQuestId: string | null;
  }): QuestDefinition {
    this.checkpoint();
    const id = opts.id.trim();
    const hasToken = (t: string) =>
      this.csvOriginal.has(t) || this.csvOverrides.has(t) || this.lastSavedCsvTexts.has(t);
    const uniq = (t: string) => {
      let candidate = t;
      let n = 1;
      while (hasToken(candidate)) {
        candidate = `${t}_${n++}`;
      }
      return candidate;
    };
    const base = defaultQuestTokenBase(id);
    const titleToken = uniq(`${base}_Title`);
    const hintToken = uniq(`${base}_Hint`);
    const replicaToken = uniq(`${base}_Leto_0`);
    const lineEnd =
      opts.targetFile.text.length === 0
        ? "\r\n"
        : opts.targetFile.text.includes("\r\n")
          ? "\r\n"
          : "\n";

    const initialLua = buildInitialQuestAssignmentLua({
      id,
      startedOnQuestId: opts.startedOnQuestId,
      titleToken,
      hintToken,
      replicaToken,
      lineEnd,
    });
    const parseFile: LoadedFile = { ...opts.targetFile, text: initialLua };
    const quest = extractQuestsFromLua(parseFile).find((q) => q.id === id);
    if (!quest) {
      throw new Error(`Failed to parse generated quest block for ${id}`);
    }

    this.addedQuests.set(id, quest);
    this.questNameSet.add(id);
    if (opts.isNewFile) {
      this.addedQuestFiles.set(opts.targetFile.path, { ...opts.targetFile, text: "", hash: "" });
    }
    this.setCsvText(titleToken, id);
    this.lastInputKey = null;
    return quest;
  }

  private addedQuestOrderedStageDrafts(quest: QuestDefinition): Array<{ draft: StageDraftValues; stage: QuestStageInfo }> {
    const drafts = this.getStageDrafts(quest);
    const out: Array<{ draft: StageDraftValues; stage: QuestStageInfo }> = [];
    quest.stages.forEach((stage, i) => {
      if (!this.isStageRemoved(quest, stage.index) && drafts[i]) {
        out.push({ draft: drafts[i], stage });
      }
    });
    for (const d of this.getAddedStageDrafts(quest)) {
      out.push({ draft: d, stage: makeEmptyStageInfo(quest.stages.length + out.length) });
    }
    return out;
  }

  private serializeAddedQuestLua(quest: QuestDefinition, lineEnd: string): string {
    const sec = this.getTriggerSections(quest);
    const ordered = this.addedQuestOrderedStageDrafts(quest);
    const numParams = this.getDerivedNumParams(quest);
    const nonEmptySection = (d: TriggerSectionDraft) =>
      d.filters.some((f) => f.present) || d.delayText.trim() !== "" || d.checkModeAnd;

    const stages: NewQuestStageLuaInput[] = ordered.map((entry, idx) => {
      const d = entry.draft;
      const ix = parseOptionalInt(d.iconXText);
      const iy = parseOptionalInt(d.iconYText);
      const mk = parseOptionalInt(d.marker3dText);
      return {
        isFirst: idx === 0,
        hintPresent: d.hintPresent,
        hintToken: d.hintTokenText,
        numParams,
        iconX: typeof ix === "number" ? ix : null,
        iconY: typeof iy === "number" ? iy : null,
        marker3d: typeof mk === "number" ? mk : null,
        flags: parseFlagsInput(d.riseStateFlagsText) ?? [],
        progressOnLua:
          idx !== 0 && nonEmptySection(d.progressOnTrigger)
            ? serializeTriggerSectionLua(d.progressOnTrigger, "\t\t\t\t", lineEnd, this.catalogIdx)
            : null,
        replicas: d.dialogue
          .filter((r) => r.present && isValidPortraitDraft(r) && r.tokenText.trim() !== "")
          .map((r) => ({
            token: r.tokenText,
            set: Number(r.portraitSetText.trim()),
            x: Number(r.portraitXText.trim()),
            y: Number(r.portraitText.trim()),
          })),
      };
    });

    return serializeNewQuestAssignmentLua({
      id: quest.id,
      titleToken: this.getTitleTokenDraft(quest),
      startedOnLua: nonEmptySection(sec.StartedOn)
        ? serializeTriggerSectionLua(sec.StartedOn, "\t", lineEnd, this.catalogIdx)
        : null,
      progressOnLua: nonEmptySection(sec.ProgressOn)
        ? serializeTriggerSectionLua(sec.ProgressOn, "\t", lineEnd, this.catalogIdx)
        : null,
      stages,
      lineEnd,
    });
  }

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
      progressOnTrigger: defaultSectionDraftFromInfo(makeEmptyStageInfo(0).progressOnSection, "", this.catalogIdx),
    });
  }

  removeAddedStageDraft(quest: QuestDefinition, addedIndex: number): void {
    const list = this.getAddedStageDrafts(quest);
    if (addedIndex >= 0 && addedIndex < list.length) {
      list.splice(addedIndex, 1);
    }
  }

  removeStage(quest: QuestDefinition, stageIndex: number): void {
    // First stage cannot be removed: it starts when the quest starts and anchors stage order
    if (quest.stages[0] && quest.stages[0].index === stageIndex) {
      return;
    }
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
    value = normalizeEditorText(value);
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

  private questDiffersFromBaseline(quest: QuestDefinition): boolean {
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
      if (i !== 0 && sectionTriggerDraftDiffersFromInfo(quest.stages[i].progressOnSection, drafts[i].progressOnTrigger, quest.sourceText, this.catalogIdx)) {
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
      for (const lang of this.poSources.keys()) {
        if (this.getPoText(lang, token) !== this.poBaselineText(lang, token)) {
          return true;
        }
      }
    }
    const fileText = quest.sourceText;
    const secDrafts = this.getTriggerSections(quest);
    for (const secName of ["StartedOn", "ProgressOn"] as const) {
      if (sectionTriggerDraftDiffersFromInfo(quest.triggerSections[secName], secDrafts[secName], fileText, this.catalogIdx)) {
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
    const portraitSetDefault =
      last && /^-?\d+$/.test(last.portraitSetText.trim()) ? last.portraitSetText.trim() : "5";
    stageDraft.dialogue.push({
      origIndex: null,
      present: true,
      tokenText: this.generateDefaultReplicaToken(stageDraft, quest),
      portraitText: "",
      portraitSetText: portraitSetDefault,
      portraitXText: "0",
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

  isQuestDirty(quest: QuestDefinition): boolean {
    if (this.addedQuests.has(quest.id) && !this.lastSavedAddedQuestIds.has(quest.id)) {
      return true;
    }
    this.ensureLastSavedFor(quest);
    const savedRemoved = this.lastSavedRemovedIndices.get(quest.id)!;
    if (!stringSetEqual(this.removedStageIndices.get(quest.id) ?? new Set(), savedRemoved)) {
      return true;
    }
    if (!stageDraftArrayEqual(this.getAddedStageDrafts(quest), this.lastSavedAddedStages.get(quest.id)!)) {
      return true;
    }
    const curStages = this.getStageDrafts(quest);
    const savedStages = this.lastSavedStageDrafts.get(quest.id)!;
    if (!stageDraftArrayEqual(curStages, savedStages, true)) {
      return true;
    }
    if (this.getTitleTokenDraft(quest) !== this.lastSavedTitleTokens.get(quest.id)) {
      return true;
    }
    const related = new Set([...questCsvTokens(quest), ...this.currentReferencedTokens(quest)]);
    for (const token of related) {
      const savedVal = this.lastSavedCsvTexts.get(token) ?? (this.csvOriginal.get(token) ?? "");
      if (this.getCsvText(token) !== savedVal) {
        return true;
      }
      for (const lang of this.poSources.keys()) {
        const savedPo = this.lastSavedPoTexts.get(lang)?.get(token) ?? this.poBaselineText(lang, token);
        if (this.getPoText(lang, token) !== savedPo) {
          return true;
        }
      }
    }
    const curTrig = this.getTriggerSections(quest);
    const savedTrig = this.lastSavedSectionTriggers.get(quest.id) ?? this.getBaselineTriggerSections(quest);
    if (
      !triggerSectionDraftEqual(curTrig.StartedOn, savedTrig.StartedOn) ||
      !triggerSectionDraftEqual(curTrig.ProgressOn, savedTrig.ProgressOn)
    ) {
      return true;
    }
    return false;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  private takeSnapshot(): SessionSnapshot {
    return {
      stageDrafts: structuredClone(this.stageDrafts),
      addedStageDrafts: structuredClone(this.addedStageDrafts),
      removedStageIndices: structuredClone(this.removedStageIndices),
      titleTokenDrafts: structuredClone(this.titleTokenDrafts),
      csvOverrides: structuredClone(this.csvOverrides),
      poOverrides: structuredClone(this.poOverrides),
      sectionTriggerDrafts: structuredClone(this.sectionTriggerDrafts),
      addedQuests: structuredClone(this.addedQuests),
      addedQuestFiles: structuredClone(this.addedQuestFiles),
      questNames: [...this.questNameSet],
    };
  }

  private restoreSnapshot(snap: SessionSnapshot): void {
    this.stageDrafts = structuredClone(snap.stageDrafts);
    this.addedStageDrafts = structuredClone(snap.addedStageDrafts);
    this.removedStageIndices = structuredClone(snap.removedStageIndices);
    this.titleTokenDrafts = structuredClone(snap.titleTokenDrafts);
    this.csvOverrides = structuredClone(snap.csvOverrides);
    this.poOverrides = structuredClone(snap.poOverrides);
    this.sectionTriggerDrafts = structuredClone(snap.sectionTriggerDrafts);
    this.addedQuests = structuredClone(snap.addedQuests);
    this.addedQuestFiles = structuredClone(snap.addedQuestFiles);
    this.questNameSet.clear();
    for (const n of snap.questNames) {
      this.questNameSet.add(n);
    }
    this.lastInputKey = null;
  }

  checkpoint(): void {
    this.past.push(this.takeSnapshot());
    this.future.length = 0;
    this.lastInputKey = null;
  }

  checkpointForInput(key: string): void {
    const now = Date.now();
    if (this.lastInputKey === key && now - this.lastInputTime < 1500) {
      this.lastInputTime = now;
      return;
    }
    this.checkpoint();
    this.lastInputKey = key;
    this.lastInputTime = now;
  }

  undo(): boolean {
    if (this.past.length === 0) {
      return false;
    }
    this.future.push(this.takeSnapshot());
    const prev = this.past.pop()!;
    this.restoreSnapshot(prev);
    return true;
  }

  redo(): boolean {
    if (this.future.length === 0) {
      return false;
    }
    this.past.push(this.takeSnapshot());
    const next = this.future.pop()!;
    this.restoreSnapshot(next);
    return true;
  }

  markSaved(
    files: LoadedFile[],
    csvFile: LoadedFile | null,
    hashesByAbsPath: Record<string, string>,
    plannedTexts: Map<string, string>,
  ): void {
    for (const f of files) {
      const h = hashesByAbsPath[f.absPath];
      if (h) f.hash = h;
    }
    if (csvFile) {
      const h = hashesByAbsPath[csvFile.absPath];
      if (h) csvFile.hash = h;
    }
    for (const f of this.addedQuestFiles.values()) {
      const h = hashesByAbsPath[f.absPath];
      if (h) f.hash = h;
    }
    for (const id of this.addedQuests.keys()) {
      this.lastSavedAddedQuestIds.add(id);
    }
    for (const src of this.poSources.values()) {
      const h = hashesByAbsPath[src.file.absPath];
      if (h) src.file.hash = h;
    }
    for (const [p, text] of plannedTexts) {
      this.lastWrittenText.set(p, text);
    }

    this.lastSavedStageDrafts = structuredClone(this.stageDrafts);
    this.lastSavedAddedStages = structuredClone(this.addedStageDrafts);
    this.lastSavedRemovedIndices = structuredClone(this.removedStageIndices);
    this.lastSavedTitleTokens = structuredClone(this.titleTokenDrafts);
    const csvTexts = new Map(this.csvOriginal);
    for (const k of this.csvOverrides.keys()) {
      csvTexts.set(k, this.getCsvText(k));
    }
    this.lastSavedCsvTexts = csvTexts;
    this.lastSavedSectionTriggers = structuredClone(this.sectionTriggerDrafts);
    this.lastSavedPoTexts = new Map();
    for (const [lang, src] of this.poSources) {
      const m = this.baselinePoMap(src);
      for (const token of (this.poOverrides.get(lang) ?? new Map()).keys()) {
        m.set(token, this.getPoText(lang, token));
      }
      this.lastSavedPoTexts.set(lang, m);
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
    const allFiles = this.getAllSourceFiles(files);
    const filesByPath = new Map(allFiles.map((f) => [f.path, f]));
    const luaPatches = new Map<string, TextPatch[]>();
    for (const f of allFiles) {
      luaPatches.set(f.path, []);
    }
    const effectiveQuests = [
      ...quests.filter((q) => !this.addedQuests.has(q.id)),
      ...this.addedQuests.values(),
    ];
    const dirtyQuestIds = this.dirtyQuestIds(effectiveQuests);

    for (const quest of effectiveQuests) {
      if (this.addedQuests.has(quest.id)) {
        continue;
      }
      if (!this.questDiffersFromBaseline(quest)) {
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
        if (i === 0 && drafts[i].dialogue.filter((x) => x.present).length === 0) {
          perQuestErrors.push(`${quest.id}: First stage must have at least one replica (add a replica to the first stage before saving)`);
        }
        if (i !== 0 && sectionTriggerDraftDiffersFromInfo(stage.progressOnSection, drafts[i].progressOnTrigger, file.text, this.catalogIdx)) {
          perQuestErrors.push(...validateTriggerSectionDraft(label + " → ProgressOn", drafts[i].progressOnTrigger, this.getTriggerValidationContext()));
        }
      });
      const addedDrafts = this.getAddedStageDrafts(quest);
      addedDrafts.forEach((d, j) => {
        perQuestErrors.push(...validateStageDraft(makeEmptyStageInfo(quest.stages.length + j), d, `${quest.id} → new stage ${j + 1}`).errors);
      });

      const secDraftsForQuest = this.getTriggerSections(quest);
      for (const secName of ["StartedOn", "ProgressOn"] as const) {
        if (sectionTriggerDraftDiffersFromInfo(quest.triggerSections[secName], secDraftsForQuest[secName], file.text, this.catalogIdx)) {
          perQuestErrors.push(...validateTriggerSectionDraft(`${quest.id} → ${secName}`, secDraftsForQuest[secName], this.getTriggerValidationContext()));
        }
      }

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
        if (i === 0) {
          const stripProgressOnSpan = stage.progressOnSection.sectionTable ? stage.progressOnSection.sectionTable.span : null;
          patches.push(
            ...buildStageLuaPatches(
              stage,
              drafts[i],
              file.text,
              derivedNumParams,
              [],
              stripProgressOnSpan ? [stripProgressOnSpan] : [],
            ),
          );
        } else {
          const stageTrig = buildTriggerSectionLuaPatches(
            stage.progressOnSection,
            drafts[i].progressOnTrigger,
            file.text,
            this.catalogIdx,
            stage.table.fieldIndent,
          );
          patches.push(...buildStageLuaPatches(stage, drafts[i], file.text, derivedNumParams, stageTrig.insertField ? [stageTrig.insertField] : []));
          patches.push(...stageTrig.patches);
        }
        if (flagsChanged && drafts[i].hintPresent) {
          patches.push(...buildNumParamsLuaPatches(stage, derivedNumParams, file.text));
        }
      });

      if (quest.stagesTable && (stageRemovalPatches.length > 0 || addedDrafts.length > 0)) {
        const lineEnd = file.text.includes("\r\n") ? "\r\n" : "\n";
        const addedStageLua = addedDrafts.map((d) =>
          formatNewStageTableLua(d, quest.stagesTable!.fieldIndent, lineEnd, derivedNumParams, this.catalogIdx),
        );
        patches.push(
          ...combineTablePatches(file.text, quest.stagesTable, [], stageRemovalPatches, addedStageLua),
        );
      }

      const existing = luaPatches.get(file.path) ?? [];
      existing.push(...patches);
      existing.push(...buildQuestTriggerLuaPatches(quest, secDraftsForQuest, file.text, this.catalogIdx));
      luaPatches.set(file.path, existing);
    }

    const nonEmptySection = (d: TriggerSectionDraft) =>
      d.filters.some((f) => f.present) || d.delayText.trim() !== "" || d.checkModeAnd;
    const addedByFile = new Map<string, QuestDefinition[]>();
    for (const q of this.addedQuests.values()) {
      const list = addedByFile.get(q.sourcePath) ?? [];
      list.push(q);
      addedByFile.set(q.sourcePath, list);
    }
    for (const [filePath, qList] of addedByFile) {
      const file = filesByPath.get(filePath);
      if (!file) {
        errors.push(`New quest target file ${filePath} not found`);
        continue;
      }
      const lineEnd =
        file.text.length === 0
          ? "\r\n"
          : file.text.includes("\r\n")
            ? "\r\n"
            : "\n";
      const blocks: string[] = [];
      for (const q of qList) {
        const perQuestErrors: string[] = [];
        const titleToken = this.getTitleTokenDraft(q).trim();
        if (titleToken === "") {
          perQuestErrors.push(`${q.id}: Title TextToken must not be empty`);
        }
        const ordered = this.addedQuestOrderedStageDrafts(q);
        ordered.forEach((entry, idx) => {
          const label = `${q.id} → Stages[${idx + 1}]`;
          perQuestErrors.push(...validateStageDraft(entry.stage, entry.draft, label).errors);
          if (idx === 0 && entry.draft.dialogue.filter((x) => x.present).length === 0) {
            perQuestErrors.push(`${q.id}: First stage must have at least one replica (add a replica to the first stage before saving)`);
          }
          if (idx !== 0 && nonEmptySection(entry.draft.progressOnTrigger)) {
            perQuestErrors.push(...validateTriggerSectionDraft(`${label} → ProgressOn`, entry.draft.progressOnTrigger, this.getTriggerValidationContext()));
          }
        });
        const sec = this.getTriggerSections(q);
        for (const secName of ["StartedOn", "ProgressOn"] as const) {
          if (nonEmptySection(sec[secName])) {
            perQuestErrors.push(...validateTriggerSectionDraft(`${q.id} → ${secName}`, sec[secName], this.getTriggerValidationContext()));
          }
        }
        if (perQuestErrors.length > 0) {
          errors.push(...perQuestErrors);
        }
        blocks.push(this.serializeAddedQuestLua(q, lineEnd));
      }
      const insertText =
        file.text.length === 0
          ? blocks.join(lineEnd + lineEnd) + lineEnd
          : (file.text.endsWith("\n") ? lineEnd : lineEnd + lineEnd) +
            blocks.join(lineEnd + lineEnd) +
            lineEnd;
      const existingPatches = luaPatches.get(file.path) ?? [];
      existingPatches.push({ span: { start: file.text.length, end: file.text.length }, text: insertText });
      luaPatches.set(file.path, existingPatches);
    }

    let csvPatches: TextPatch[] = [];
    const effectiveCsvChanges = new Map(this.csvOverrides);
    const anchorsByToken = new Map<string, string[]>();

    const cleanList = (list: Array<string | null | undefined>): string[] =>
      list.filter((x): x is string => !!x);

    for (const q of effectiveQuests) {
      if (!this.addedQuests.has(q.id) && !this.questDiffersFromBaseline(q)) {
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
      return { writes: [], errors, changedQuestCount: dirtyQuestIds.size, plannedTexts: new Map() };
    }

    const poWrites: FileWriteRequest[] = [];
    const poPlanned = new Map<string, string>();
    for (const src of this.poSources.values()) {
      const desired = new Map(this.poOverrides.get(src.lang) ?? new Map());
      const poPatches = buildPoPatches(
        src.file.text,
        src.parsed,
        desired,
        (tok) => this.getCsvText(tok),
        src.file.text.includes("\r\n") ? "\r\n" : "\n",
      );
      const patchedPo = applyPatches(src.file.text, poPatches);
      poPlanned.set(src.file.absPath, patchedPo);
      const refOnDisk = this.lastWrittenText.get(src.file.absPath) ?? src.file.text;
      if (patchedPo !== refOnDisk) {
        poWrites.push({
          path: src.file.absPath,
          expectedHash: src.file.hash,
          newBytes: Array.from(encodeLuaFile({ ...src.file, text: patchedPo })),
        });
      }
    }

    const writes: FileWriteRequest[] = [];
    const plannedTexts = new Map<string, string>();
    for (const [path, patches] of luaPatches) {
      const file = filesByPath.get(path)!;
      const patchedText = applyPatches(file.text, patches);
      plannedTexts.set(file.absPath, patchedText);
      const referenceOnDisk = this.lastWrittenText.get(file.absPath) ?? file.text;
      if (patchedText !== referenceOnDisk) {
        writes.push({
          path: file.absPath,
          expectedHash: file.hash,
          newBytes: Array.from(encodeLuaFile({ ...file, text: patchedText })),
        });
      }
    }

    if (csvFile) {
      const patchedCsv = applyPatches(csvFile.text, csvPatches);
      plannedTexts.set(csvFile.absPath, patchedCsv);
      const referenceOnDisk = this.lastWrittenText.get(csvFile.absPath) ?? csvFile.text;
      if (patchedCsv !== referenceOnDisk) {
        writes.push({
          path: csvFile.absPath,
          expectedHash: csvFile.hash,
          newBytes: Array.from(encodeLuaFile({ ...csvFile, text: patchedCsv })),
        });
      }
    }

    return {
      writes: [...writes, ...poWrites],
      errors: [],
      changedQuestCount: dirtyQuestIds.size,
      plannedTexts: new Map([...plannedTexts, ...poPlanned]),
    };
  }
}
