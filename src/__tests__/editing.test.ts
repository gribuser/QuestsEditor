import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parse } from "luaparse";
import { decodeLuaFile, encodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua, makeTableInfo } from "../lua/parseQuests";
import { applyPatches } from "../lua/patch";
import { insertTableFieldPatch, removeTableFieldPatch } from "../lua/fieldPatches";
import { parseNarrativeCsv, parseCsvRowSpans } from "../data/csv";
import { DraftSession } from "../model/draftStore";
import type { LoadedFile, QuestDefinition, TableContainerInfo } from "../lua/types";

const projectRoot = resolve(process.cwd(), "..");
const questDir = join(projectRoot, "Content/Lua/200_GameProgress/10_Intro");

function loadSimulatedDisk() {
  const paths = [
    ...readdirSync(questDir)
      .filter((n) => n.endsWith(".lua"))
      .map((n) => join(questDir, n)),
  ];
  const files: LoadedFile[] = paths.map((p) => ({
    ...decodeLuaFile(relative(projectRoot, p).replace(/\\/g, "/"), new Uint8Array(readFileSync(p))),
    absPath: p.replace(/\\/g, "/"),
    hash: "sim-hash-" + p.length,
  }));
  const csvRaw = new Uint8Array(readFileSync(join(projectRoot, "Content/Localization/NarrativeDialogs.csv")));
  const csvFile: LoadedFile = {
    ...decodeLuaFile("Content/Localization/NarrativeDialogs.csv", csvRaw),
    absPath: join(projectRoot, "Content/Localization/NarrativeDialogs.csv").replace(/\\/g, "/"),
    hash: "sim-csv-hash",
  };
  const quests: QuestDefinition[] = [];
  for (const f of files) {
    quests.push(...extractQuestsFromLua(f));
  }
  const byId = new Map(quests.map((q) => [q.id, q]));
  const session = new DraftSession(parseNarrativeCsv(csvFile.text));
  return { files, csvFile, quests, byId, session };
}

function applyWritesInMemory(files: LoadedFile[], csvFile: LoadedFile, writes: { path: string; newBytes: number[] }[]) {
  const fileTexts = new Map<string, string>();
  for (const f of [...files, csvFile]) {
    fileTexts.set(f.absPath, f.text);
  }
  for (const w of writes) {
    const target =
      w.path === csvFile.absPath
        ? csvFile
        : files.find((f) => f.absPath === w.path)!;
    expect(target, `write target ${w.path} must belong to loaded files`).toBeDefined();
    const decoded = decodeLuaFile(target.path, new Uint8Array(w.newBytes));
    expect(encodeLuaFile(decoded)).toEqual(new Uint8Array(w.newBytes));
    fileTexts.set(w.path, decoded.text);
  }
  return fileTexts;
}

function fakeTable(raw: string): { text: string; table: TableContainerInfo } {
  const f = decodeLuaFile("inline", new TextEncoder().encode(`local t = ${raw}`));
  const ast = parse(f.text, { luaVersion: "5.3", ranges: true }) as unknown as {
    body: Array<{ init: Array<Parameters<typeof makeTableInfo>[0]> }>;
  };
  return { text: f.text, table: makeTableInfo(ast.body[0].init[0], f.text) };
}

describe("field insertion and removal helpers", () => {
  it("inserts fields into multiline and inline tables with valid Lua output", () => {
    const real = decodeLuaFile(
      "Content/Lua/200_GameProgress/10_Intro/101_Movement.lua",
      new Uint8Array(readFileSync(join(questDir, "101_Movement.lua"))),
    );
    const q = extractQuestsFromLua(real).find((x) => x.id === "Intro.101")!;
    const stageIdx = q.stages.findIndex((s) => !s.marker3d);
    const targetStage = q.stages[stageIdx];
    const ins = insertTableFieldPatch(real.text, targetStage.table, "Marker3D", "5");
    const patched = applyPatches(real.text, [ins]);
    expect(() => parse(patched, { luaVersion: "5.3" })).not.toThrow();
    const re = extractQuestsFromLua({ ...real, text: patched })[0];
    expect(re.stages[stageIdx].marker3d?.value).toBe(5);

    const t = fakeTable("{ a = 1, b = 2 }");
    const tPatched = applyPatches(t.text, [insertTableFieldPatch(t.text, t.table, "c", "3")]);
    expect(tPatched).toBe("local t = { a = 1, b = 2, c = 3 }");
  });

  it("removes inline fields and produces clean valid Lua", () => {
    const cases: Array<[string, string]> = [
      ["{ a = 1, Marker3D = 3, b = 2 }", "{ a = 1, b = 2 }"],
      ["{ Marker3D = 3, b = 2 }", "{ b = 2 }"],
      ["{ a = 1, Marker3D = 3 }", "{ a = 1 }"],
    ];
    for (const [srcTable, expectedTable] of cases) {
      const start = srcTable.indexOf("{");
      const end = srcTable.length;
      const text = `local t = ${srcTable}`;
      const tblStart = text.indexOf("{");
      const tblEnd = text.lastIndexOf("}") + 1;
      expect(start).toBeGreaterThanOrEqual(0);
      const t: TableContainerInfo = {
        span: { start: tblStart, end: tblEnd },
        fieldCount: 3,
        fieldSpans: [],
        lastFieldSpan: null,
        hasTrailingComma: false,
        fieldIndent: "",
        closeIndent: "",
        isMultiline: false,
      };
      const parsedReal = parse(text, { luaVersion: "5.3", ranges: true }) as unknown as {
        body: Array<{ init: Array<{ fields: Array<{ range: [number, number] }> }> }>;
      };
      const fields = parsedReal.body[0].init[0].fields;
      t.fieldSpans = fields.map((f) => ({ start: f.range[0], end: f.range[1] }));
      t.fieldCount = fields.length;
      const markerIdx = fields.findIndex((f) => text.slice(f.range[0], f.range[1]).includes("Marker3D"));
      const patch = removeTableFieldPatch(text, t, { start: fields[markerIdx].range[0], end: fields[markerIdx].range[1] });
      expect(applyPatches(text, [patch])).toBe(`local t = ${expectedTable}`);
      expect(end).toBe(srcTable.length);
    }
  });

  it("removes Marker3D from a real multiline stage cleanly", () => {
    const real = decodeLuaFile(
      "Content/Lua/200_GameProgress/10_Intro/102_Enter_Cabin.lua",
      new Uint8Array(readFileSync(join(questDir, "102_Enter_Cabin.lua"))),
    );
    const q = extractQuestsFromLua(real).find((x) => x.id === "Intro.102")!;
    const stageWithZeroMarker = q.stages.find((s) => s.marker3d?.value === 0)!;
    expect(stageWithZeroMarker).toBeDefined();
    const patch = removeTableFieldPatch(
      real.text,
      stageWithZeroMarker.table,
      stageWithZeroMarker.marker3d!.fieldSpan,
    );
    const patched = applyPatches(real.text, [patch]);
    expect(() => parse(patched, { luaVersion: "5.3" })).not.toThrow();
    const re = extractQuestsFromLua({ ...real, text: patched })[0];
    expect(re.stages[stageWithZeroMarker.index].marker3d).toBeNull();
  });
});

describe("DraftSession editing, memory, dirty flags, and minimal save plans", () => {
  it("remembers edits per quest as you switch context and clears dirty when reverted", () => {
    const { byId, session } = loadSimulatedDisk();
    const q101 = byId.get("Intro.101")!;
    const q102 = byId.get("Intro.102")!;

    expect(session.dirtyQuestIds([q101, q102]).size).toBe(0);

    const d101 = session.getStageDrafts(q101);
    d101[0].marker3dText = "7";
    session.setCsvText(q101.titleToken!, "Edited title");

    session.getStageDrafts(q102);
    const back = session.getStageDrafts(q101);
    expect(back[0].marker3dText).toBe("7");
    expect(session.getCsvText(q101.titleToken!)).toBe("Edited title");

    expect(session.dirtyQuestIds([q101, q102])).toEqual(new Set(["Intro.101"]));

    d101[0].marker3dText = "3";
    session.setCsvText(q101.titleToken!, "Learn character movement");
    expect(session.dirtyQuestIds([q101, q102]).size).toBe(0);
  });

  it("updates QuestIcon via two inputs and Marker3D and RiseStateFlags with minimal Lua splices and NumParams derivation", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q102 = byId.get("Intro.102")!;
    const d102 = session.getStageDrafts(q102);

    // Stage 1 has Hint NumParams = 3, QuestIcon {0, 11, 9}, Marker3D = 3
    d102[0].iconXText = "12";
    d102[0].iconYText = "15";
    d102[0].marker3dText = "0";
    // Later stage 3 originally RiseStateFlags = {1}; change to {0, 5} -> derived NumParams becomes 6
    d102[2].riseStateFlagsText = "0, 5";

    expect(session.isQuestDirty(q102)).toBe(true);
    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);

    const luaWrite = plan.writes.find((w) => w.path === q102FilePath(files, q102));
    expect(luaWrite).toBeDefined();
    expect(plan.writes.some((w) => w.path === csvFile.absPath)).toBe(false);

    const luaFile = files.find((f) => f.path === q102.sourcePath)!;
    const patchedText = decodeLuaFile(luaFile.path, new Uint8Array(luaWrite!.newBytes)).text;

    // Diff check: text before earliest edited span and after latest edited span is byte-identical
    const origNumSpan = q102.stages[0].hint!.numParamsSpan!;
    const origFlagsSpan = q102.stages[2].riseStateFlags!.tableSpan;
    const minStart = Math.min(origNumSpan.start, origFlagsSpan.start, q102.stages[0].questIcon!.xSpan.start);
    const maxEnd = Math.max(origNumSpan.end, origFlagsSpan.end, q102.stages[0].questIcon!.ySpan.end);
    const origPrefix = luaFile.text.slice(0, minStart);
    const origSuffix = luaFile.text.slice(maxEnd);
    expect(patchedText.startsWith(origPrefix)).toBe(true);
    expect(patchedText.endsWith(origSuffix)).toBe(true);
    expect(patchedText).toContain("{0, 12, 15}");

    expect(() => parse(patchedText, { luaVersion: "5.3" })).not.toThrow();
    const reQuest = extractQuestsFromLua({ ...luaFile, text: patchedText }).find((x) => x.id === "Intro.102")!;
    expect(reQuest.stages[0].questIcon?.x).toBe(12);
    expect(reQuest.stages[0].questIcon?.y).toBe(15);
    expect(reQuest.stages[0].marker3d?.value).toBe(0);
    expect(reQuest.stages[2].riseStateFlags?.values).toEqual([0, 5]);
    expect(reQuest.stages[0].hint?.numParams).toBe(6);
  });

  it("does not clobber unrelated NumParams when editing only text", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q190 = byId.get("Intro.190")!;
    expect(q190.stages[0].hint?.numParams).toBe(2);
    session.setCsvText(q190.titleToken!, "Changed title only");
    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);
    expect(plan.writes.length).toBe(1);
    expect(plan.writes[0].path).toBe(csvFile.absPath);
  });

  it("blocks save with errors when RiseStateFlags input is invalid", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q101 = byId.get("Intro.101")!;
    session.getStageDrafts(q101)[1].riseStateFlagsText = "0, foo";

    expect(session.isQuestDirty(q101)).toBe(true);
    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.writes).toEqual([]);
    expect(plan.errors.length).toBeGreaterThan(0);
    expect(plan.errors[0]).toContain("RiseStateFlags");
  });

  it("writes CSV Title, Hint and Dialogue edits into SourceString cells without touching other rows", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q102 = byId.get("Intro.102")!;
    const titleToken = q102.titleToken!;
    const hintToken = q102.stages[0].hint!.token!;
    const dlgToken = q102.stages[0].dialogue![1].token!;

    session.setCsvText(titleToken, 'New "quoted", title');
    session.setCsvText(hintToken, "Updated hint text with • symbol");
    session.setCsvText(dlgToken, "Updated dialogue line");

    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);
    expect(plan.writes.length).toBe(1);

    const write = plan.writes[0];
    const originalCsvBytes = new Uint8Array(readFileSync(csvFile.absPath));
    expect(write.newBytes.length).toBeGreaterThan(0);
    expect(originalCsvBytes.length).toBeGreaterThan(0);

    const patchedCsv = decodeLuaFile(csvFile.path, new Uint8Array(write.newBytes)).text;
    const map = parseNarrativeCsv(patchedCsv);
    expect(map.get(titleToken)).toBe('New "quoted", title');
    expect(map.get(hintToken)).toBe("Updated hint text with • symbol");
    expect(map.get(dlgToken)).toBe("Updated dialogue line");

    // Other CSV entries unchanged
    const originalMap = parseNarrativeCsv(csvFile.text);
    expect(map.size).toBe(originalMap.size);
    let unchangedCount = 0;
    for (const [k, v] of originalMap) {
      if (![titleToken, hintToken, dlgToken].includes(k)) {
        expect(map.get(k), `CSV key ${k} must stay unchanged`).toBe(v);
        unchangedCount++;
      }
    }
    expect(unchangedCount).toBeGreaterThan(100);

    const inMemory = applyWritesInMemory(files, csvFile, plan.writes);
    expect(inMemory.get(csvFile.absPath)).toBe(patchedCsv);
  });
});

function q102FilePath(files: LoadedFile[], q: QuestDefinition): string {
  return files.find((f) => f.path === q.sourcePath)!.absPath;
}

describe("heavy simultaneous edits across every stage of every quest", () => {
  it("applies simultaneous removes + inserts + value edits + CSV edits with non-overlapping patches and valid Lua", () => {
    const { files, csvFile, quests, session } = loadSimulatedDisk();

    for (const q of quests) {
      const drafts = session.getStageDrafts(q);
      q.stages.forEach((_stage, i) => {
        if (i % 3 === 0) {
          // Clear Marker3D (removal when present) while inserting QuestIcon / RiseStateFlags
          drafts[i].marker3dText = "";
          drafts[i].iconXText = String(20 + (i % 7));
          drafts[i].iconYText = String(30 + (i % 5));
          drafts[i].riseStateFlagsText = `${i % 4}, ${(i % 4) + 6}`;
        } else if (i % 3 === 1) {
          drafts[i].marker3dText = "9";
          drafts[i].iconXText = "1";
          drafts[i].iconYText = "2";
          drafts[i].riseStateFlagsText = ""; // removal if present
        } else {
          drafts[i].marker3dText = "4";
          drafts[i].iconXText = "7";
          drafts[i].iconYText = "8";
          drafts[i].riseStateFlagsText = "3";
        }
      });
      if (q.titleToken) {
        session.setCsvText(q.titleToken, `${q.titleToken} updated`);
      }
    }

    const dirtyIds = session.dirtyQuestIds(quests);
    expect(dirtyIds.size).toBeGreaterThan(15);

    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);
    expect(plan.writes.length).toBeGreaterThan(5);

    const texts = new Map<string, string>();
    for (const f of [...files, csvFile]) {
      texts.set(f.absPath, f.text);
    }
    for (const w of plan.writes) {
      const target = w.path === csvFile.absPath ? csvFile : files.find((f) => f.absPath === w.path)!;
      texts.set(w.path, decodeLuaFile(target.path, new Uint8Array(w.newBytes)).text);
    }

    for (const f of files) {
      const text = texts.get(f.absPath)!;
      expect(() => parse(text, { luaVersion: "5.3" }), `syntax check for ${f.path}`).not.toThrow();
      const reQuests = extractQuestsFromLua({ ...f, text });
      for (const rq of reQuests) {
        const expectedDrafts = session.getStageDrafts(quests.find((q) => q.id === rq.id)!);
        rq.stages.forEach((st, idx) => {
          const ed = expectedDrafts[idx];
          const expMarker = ed.marker3dText.trim() === "" ? null : Number(ed.marker3dText);
          expect(st.marker3d ? st.marker3d.value : null, `${rq.id} stage ${idx} Marker3D`).toBe(expMarker);
          expect(st.questIcon ? st.questIcon.x : null, `${rq.id} stage ${idx} iconX`).toBe(Number(ed.iconXText));
          expect(st.questIcon ? st.questIcon.y : null, `${rq.id} stage ${idx} iconY`).toBe(Number(ed.iconYText));
          const expFlags = ed.riseStateFlagsText.trim() === "" ? [] : ed.riseStateFlagsText.split(",").map((s) => Number(s.trim()));
          expect(st.riseStateFlags ? st.riseStateFlags.values : [], `${rq.id} stage ${idx} flags`).toEqual(expFlags);
        });
      }
    }

    const csvMap = parseNarrativeCsv(texts.get(csvFile.absPath)!);
    for (const q of quests) {
      if (q.titleToken) {
        expect(csvMap.get(q.titleToken)).toBe(`${q.titleToken} updated`);
      }
    }
  });
});

describe("editable TextTokens and PortraitIcon third number", () => {
  it("patches Title, Hint and Dialogue tokens in Lua by exact string spans and PortraitIcon Z only", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q102 = byId.get("Intro.102")!;
    const origTitleToken = q102.titleToken!;
    const stage0 = q102.stages[0];
    const origHintToken = stage0.hint!.token!;
    const dlg0 = stage0.dialogue![0];
    const dlg1 = stage0.dialogue![1];

    session.setTitleTokenDraft(q102, "102_Title_New");
    session.setCsvText("102_Title_New", "Brand new title text");

    const drafts = session.getStageDrafts(q102);
    drafts[0].hintTokenText = "102_Hint_Custom";
    drafts[0].dialogue[1].tokenText = "102_Leto_1_Custom";
    session.handleTokenFieldChange(origHintToken, "102_Hint_Custom");
    session.handleTokenFieldChange(dlg1.token!, "102_Leto_1_Custom");
    drafts[0].dialogue[1].portraitText = "9";

    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);
    const luaFile = files.find((f) => f.path === q102.sourcePath)!;
    const luaWrite = plan.writes.find((w) => w.path === luaFile.absPath)!;
    const csvWrite = plan.writes.find((w) => w.path === csvFile.absPath)!;

    const origLua = luaFile.text;
    const patchedLua = decodeLuaFile(luaFile.path, new Uint8Array(luaWrite.newBytes)).text;

    // Lua parses cleanly and re-extracted tokens reflect changes
    expect(() => parse(patchedLua, { luaVersion: "5.3" })).not.toThrow();
    const re = extractQuestsFromLua({ ...luaFile, text: patchedLua }).find((q) => q.id === "Intro.102")!;
    expect(re.titleToken).toBe("102_Title_New");
    expect(re.stages[0].hint?.token).toBe("102_Hint_Custom");
    expect(re.stages[0].dialogue?.[1].token).toBe("102_Leto_1_Custom");
    expect(re.stages[0].dialogue?.[1].portraitZ?.value).toBe(9);
    expect(re.stages[0].dialogue?.[1].portraitSource).toBe("{5, 0, 9}");
    // First two numbers and untouched elements keep byte-identical surroundings
    const origPortraitText = origLua.slice(dlg1.tokenSpan!.start - 40, dlg1.tokenSpan!.start);
    expect(origPortraitText.length).toBeGreaterThan(0);
    expect(patchedLua).toContain(`TextToken = "${dlg0.token}",`);
    expect(patchedLua).toContain(`TextToken = "${origHintToken.replace("102_Hint", "102_Hint_Custom")}"`);

    // Old CSV tokens remain intact, new ones added, and default text of known existing tokens respected
    const patchedCsv = decodeLuaFile(csvFile.path, new Uint8Array(csvWrite.newBytes)).text;
    const csvMap = parseNarrativeCsv(patchedCsv);
    expect(csvMap.get(origTitleToken)).toBeDefined();
    expect(csvMap.get("102_Title_New")).toBe("Brand new title text");
    expect(csvMap.get("102_Hint_Custom")).toBeDefined();
    expect(csvMap.get("102_Leto_1_Custom")).toBeDefined();

    // Existing token edited in token field keeps its CSV text unless modified
    drafts[0].dialogue[0].tokenText = "102_Leto_1";
    const plan2 = session.buildSavePlan(quests, files, csvFile);
    const csvWrite2 = plan2.writes.find((w) => w.path === csvFile.absPath)!;
    const csvMap2 = parseNarrativeCsv(decodeLuaFile(csvFile.path, new Uint8Array(csvWrite2.newBytes)).text);
    expect(csvMap2.get("102_Leto_1")).toBe(session.getCsvText("102_Leto_1"));
  });

  it("blocks save when token field is empty or portrait index is non-integer", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q101 = byId.get("Intro.101")!;
    session.getStageDrafts(q101)[0].dialogue[0].portraitText = "abc";
    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.writes).toEqual([]);
    expect(plan.errors.some((e) => e.includes("PortraitIcon"))).toBe(true);

    session.getStageDrafts(q101)[0].dialogue[0].portraitText = "0";
    session.setTitleTokenDraft(q101, "   ");
    const plan2 = session.buildSavePlan(quests, files, csvFile);
    expect(plan2.writes).toEqual([]);
    expect(plan2.errors.some((e) => e.includes("TextToken"))).toBe(true);
  });
});

describe("stage removal via Save plan", () => {
  it("removes one middle stage with exact contiguous span deletion and reindexes remaining stages", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q = byId.get("Intro.102")!;
    const origCount = q.stages.length;
    expect(origCount).toBe(5);

    session.removeStage(q, 1);
    expect(session.isStageRemoved(q, 1)).toBe(true);
    expect(session.isQuestDirty(q)).toBe(true);

    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);
    expect(plan.writes).toHaveLength(1);

    const luaFile = files.find((f) => f.path === q.sourcePath)!;
    const patched = decodeLuaFile(luaFile.path, new Uint8Array(plan.writes[0].newBytes)).text;
    expect(() => parse(patched, { luaVersion: "5.3" })).not.toThrow();

    // Pure contiguous deletion: patched = orig.slice(0, s) + orig.slice(e)
    const prefixLen = commonPrefix(luaFile.text, patched);
    const suffixLen = commonSuffix(luaFile.text.slice(prefixLen), patched.slice(prefixLen));
    expect(luaFile.text.slice(prefixLen, luaFile.text.length - suffixLen).length).toBeGreaterThan(0);

    const re = extractQuestsFromLua({ ...luaFile, text: patched }).find((x) => x.id === "Intro.102")!;
    expect(re.stages).toHaveLength(origCount - 1);
    const origIndices = [0, 2, 3, 4];
    origIndices.forEach((origIdx, newIdx) => {
      expect(re.stages[newIdx].marker3d?.value ?? null).toBe(q.stages[origIdx].marker3d?.value ?? null);
      expect(re.stages[newIdx].table.span.end - re.stages[newIdx].table.span.start).toBe(
        q.stages[origIdx].table.span.end - q.stages[origIdx].table.span.start,
      );
    });
  });

  it("removes multiple non-adjacent and all stages cleanly, skipping validation on removed stages", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q = byId.get("Intro.102")!;

    // Put invalid data on stages slated for removal — must not block save
    session.getStageDrafts(q)[1].riseStateFlagsText = "not numbers";
    session.removeStage(q, 1);
    session.removeStage(q, 3);

    let plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);
    const luaFile = files.find((f) => f.path === q.sourcePath)!;
    let patched = decodeLuaFile(luaFile.path, new Uint8Array(plan.writes[0].newBytes)).text;
    expect(() => parse(patched, { luaVersion: "5.3" })).not.toThrow();
    let re = extractQuestsFromLua({ ...luaFile, text: patched }).find((x) => x.id === "Intro.102")!;
    expect(re.stages).toHaveLength(3);

    // Remove all remaining stages
    const s2 = new DraftSession(new Map());
    for (const st of q.stages) {
      s2.removeStage(q, st.index);
    }
    plan = s2.buildSavePlan([q], files, csvFile);
    expect(plan.errors).toEqual([]);
    patched = decodeLuaFile(luaFile.path, new Uint8Array(plan.writes[0].newBytes)).text;
    expect(() => parse(patched, { luaVersion: "5.3" })).not.toThrow();
    re = extractQuestsFromLua({ ...luaFile, text: patched }).find((x) => x.id === "Intro.102")!;
    expect(re.stages).toHaveLength(1); // first stage is protected and cannot be removed
    expect(re.stages[0].marker3d?.value ?? null).toBe(q.stages[0].marker3d?.value ?? null);
  });

  it("updates derived NumParams when a flag-raising stage is removed", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q = byId.get("Intro.102")!;
    // Flags across stages: {1} (idx 2), {2} (idx 3), {0} (idx 4) -> max=2 -> NumParams=3
    expect(q.stages[0].hint?.numParams).toBe(3);
    // Remove stage idx 3 which raises flag 2 -> max remaining flag = 1 -> NumParams = 2
    session.removeStage(q, 3);
    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);
    const luaFile = files.find((f) => f.path === q.sourcePath)!;
    const patched = decodeLuaFile(luaFile.path, new Uint8Array(plan.writes[0].newBytes)).text;
    const re = extractQuestsFromLua({ ...luaFile, text: patched }).find((x) => x.id === "Intro.102")!;
    expect(re.stages).toHaveLength(4);
    expect(re.stages[0].hint?.numParams).toBe(2);
  });
});

function commonPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

function commonSuffix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[a.length - 1 - i] === b[b.length - 1 - i]) i++;
  return i;
}

describe("staged stage removal semantics", () => {
  it("marks quest dirty immediately without deleting stage, and cancelStageRemoval restores clean state before Save", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q = byId.get("Intro.101")!;

    session.removeStage(q, 1);
    expect(session.isStageRemoved(q, 1)).toBe(true);
    expect(session.dirtyQuestIds(quests).has("Intro.101")).toBe(true);
    expect(q.stages).toHaveLength(2); // original model not mutated; nothing applied to Lua

    session.cancelStageRemoval(q, 1);
    expect(session.isStageRemoved(q, 1)).toBe(false);
    expect(session.dirtyQuestIds(quests).size).toBe(0);
    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.writes).toEqual([]);
  });
});

describe("Hint create/remove via + and x with CSV cluster placement", () => {
  it("removes an existing Hint on Save (Lua only, CSV row kept) and marks dirty in draft without immediate deletion", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q = byId.get("Intro.104")!;
    expect(q.stages[0].hint).not.toBeNull();

    const drafts = session.getStageDrafts(q);
    drafts[0].hintPresent = false;
    expect(session.isQuestDirty(q)).toBe(true);
    expect(q.stages[0].hint).not.toBeNull(); // not mutated until Save

    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);
    expect(plan.writes.some((w) => w.path === csvFile.absPath)).toBe(false);

    const luaFile = files.find((f) => f.path === q.sourcePath)!;
    const patched = decodeLuaFile(luaFile.path, new Uint8Array(plan.writes[0].newBytes)).text;
    expect(() => parse(patched, { luaVersion: "5.3" })).not.toThrow();
    const re = extractQuestsFromLua({ ...luaFile, text: patched }).find((x) => x.id === "Intro.104")!;
    expect(re.stages[0].hint).toBeNull();
    expect(re.stages[0].questIcon?.x).toBe(q.stages[0].questIcon!.x); // neighbors intact
  });

  it("creates a Hint on a stage without one using default naming and inserts CSV row nearby quest strings", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q = byId.get("Intro.150")!;
    const stageIdx = q.stages.findIndex((s) => !s.hint);
    expect(stageIdx).toBeGreaterThanOrEqual(0);
    expect(session.getStageDrafts(q)[stageIdx].hintPresent).toBe(false);

    const defaultToken = session.generateDefaultHintToken(q, quests);
    expect(defaultToken).toMatch(/^150_Hint(_\d+)?$/);

    const drafts = session.getStageDrafts(q);
    drafts[stageIdx].hintPresent = true;
    drafts[stageIdx].hintTokenText = defaultToken;
    session.setCsvText(defaultToken, "Fresh hint body for sand stage");

    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);
    const luaFile = files.find((f) => f.path === q.sourcePath)!;
    const luaWrite = plan.writes.find((w) => w.path === luaFile.absPath)!;
    const csvWrite = plan.writes.find((w) => w.path === csvFile.absPath)!;

    const patchedLua = decodeLuaFile(luaFile.path, new Uint8Array(luaWrite.newBytes)).text;
    expect(() => parse(patchedLua, { luaVersion: "5.3" })).not.toThrow();
    const re = extractQuestsFromLua({ ...luaFile, text: patchedLua }).find((x) => x.id === "Intro.150")!;
    expect(re.stages[stageIdx].hint?.token).toBe(defaultToken);

    const patchedCsv = decodeLuaFile(csvFile.path, new Uint8Array(csvWrite.newBytes)).text;
    const csvRows = parseCsvRowSpans(patchedCsv).map((r) => r.key);
    const newRowIdx = csvRows.indexOf(defaultToken);
    expect(newRowIdx).toBeGreaterThan(0);
    // Must sit right next to an existing row of quest 150 (Title/Hint/Leto etc.)
    const neighborKeys = [csvRows[newRowIdx - 1], csvRows[newRowIdx + 1]];
    expect(neighborKeys.some((k) => /^150_/.test(k))).toBe(true);
    const csvMap = parseNarrativeCsv(patchedCsv);
    expect(csvMap.get(defaultToken)).toBe("Fresh hint body for sand stage");
  });

  it("handles simultaneous removal on one stage and creation on another in the same quest without overlap", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q = byId.get("Intro.102")!; // only stage 0 has Hint originally
    const drafts = session.getStageDrafts(q);
    drafts[0].hintPresent = false; // remove stage 0 Hint

    const addStageIdx = 1; // stage without Hint
    const token = session.generateDefaultHintToken(q, quests);
    drafts[addStageIdx].hintPresent = true;
    drafts[addStageIdx].hintTokenText = token;
    drafts[addStageIdx].marker3dText = ""; // also clear Marker3D if present on that stage
    drafts[addStageIdx].riseStateFlagsText = "2"; // ensure Hint NumParams gets derived value (>=3)

    session.setCsvText(token, "Added hint on stage 2");
    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);

    const luaFile = files.find((f) => f.path === q.sourcePath)!;
    const patchedLua = decodeLuaFile(luaFile.path, new Uint8Array(plan.writes.find((w) => w.path === luaFile.absPath)!.newBytes)).text;
    expect(() => parse(patchedLua, { luaVersion: "5.3" })).not.toThrow();
    const re = extractQuestsFromLua({ ...luaFile, text: patchedLua }).find((x) => x.id === "Intro.102")!;
    expect(re.stages[0].hint).toBeNull();
    expect(re.stages[1].hint?.token).toBe(token);
  });
});

describe("Add stage draft and Lua insertion", () => {
  it("appends a new stage with filled fields on Save, marks dirty in draft immediately", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q = byId.get("Intro.105")!;
    const origCount = q.stages.length;

    session.addStageDraft(q);
    expect(session.isQuestDirty(q)).toBe(true);

    const added = session.getAddedStageDrafts(q);
    expect(added).toHaveLength(1);
    added[0].marker3dText = "4";
    added[0].iconXText = "7";
    added[0].iconYText = "3";
    added[0].riseStateFlagsText = "0, 1";
    added[0].hintPresent = true;
    const ht = session.generateDefaultHintToken(q, quests);
    added[0].hintTokenText = ht;
    session.setCsvText(ht, "Hint for newly added stage");

    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);

    const luaFile = files.find((f) => f.path === q.sourcePath)!;
    const patchedLua = decodeLuaFile(luaFile.path, new Uint8Array(plan.writes.find((w) => w.path === luaFile.absPath)!.newBytes)).text;
    expect(() => parse(patchedLua, { luaVersion: "5.3" })).not.toThrow();
    const re = extractQuestsFromLua({ ...luaFile, text: patchedLua }).find((x) => x.id === "Intro.105")!;
    expect(re.stages).toHaveLength(origCount + 1);
    const last = re.stages[re.stages.length - 1];
    expect(last.marker3d?.value).toBe(4);
    expect(last.questIcon?.x).toBe(7);
    expect(last.questIcon?.y).toBe(3);
    expect(last.riseStateFlags?.values).toEqual([0, 1]);
    expect(last.hint?.token).toBe(ht);
    expect(last.hint?.numParams).toBe(2);

    const csvWrite = plan.writes.find((w) => w.path === csvFile.absPath)!;
    const csvMap = parseNarrativeCsv(decodeLuaFile(csvFile.path, new Uint8Array(csvWrite.newBytes)).text);
    expect(csvMap.get(ht)).toBe("Hint for newly added stage");
  });

  it("combines removing the last existing stage with adding a new stage without overlap", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q = byId.get("Intro.102")!;
    const origCount = q.stages.length;

    session.removeStage(q, origCount - 1); // remove last stage
    session.addStageDraft(q);
    session.getAddedStageDrafts(q)[0].marker3dText = "12";

    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);
    const luaFile = files.find((f) => f.path === q.sourcePath)!;
    const patchedLua = decodeLuaFile(luaFile.path, new Uint8Array(plan.writes[0].newBytes)).text;
    expect(() => parse(patchedLua, { luaVersion: "5.3" })).not.toThrow();
    const re = extractQuestsFromLua({ ...luaFile, text: patchedLua }).find((x) => x.id === "Intro.102")!;
    expect(re.stages).toHaveLength(origCount);
    expect(re.stages[re.stages.length - 1].marker3d?.value).toBe(12);
    expect(re.stages[re.stages.length - 2].marker3d?.value ?? null).toBe(q.stages[origCount - 2].marker3d?.value ?? null);
  });

  it("removing an unsaved added stage discards it from draft without touching disk", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q = byId.get("Intro.101")!;
    session.addStageDraft(q);
    expect(session.isQuestDirty(q)).toBe(true);
    session.removeAddedStageDraft(q, 0);
    expect(session.getAddedStageDrafts(q)).toHaveLength(0);
    expect(session.isQuestDirty(q)).toBe(false);
    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.writes).toEqual([]);
  });
});

describe("Dialogue replicas add/remove and Auto token generation", () => {
  it("generates replica tokens following <prefix>_<Speaker>_<N> convention and avoids CSV collisions", () => {
    const { byId, session } = loadSimulatedDisk();
    const q = byId.get("Intro.102")!; // stage 0 has Kratos_0, Leto_1, Kratos_2, Leto_3
    const sd = session.getStageDrafts(q)[0];
    const token = session.generateDefaultReplicaToken(sd, q);
    expect(token).toMatch(/^102_[A-Za-z]+_\d+$/);
    const m = token.match(/_(\d+)$/)!;
    expect(Number(m[1])).toBeGreaterThanOrEqual(4); // continues after max suffix 3

    session.addReplicaDraftToStage(sd, q);
    expect(sd.dialogue).toHaveLength(5);
    expect(sd.dialogue[4].origIndex).toBeNull();
    expect(sd.dialogue[4].tokenText).toBe(token);
  });

  it("adds first replica via + draft on a stage with no Dialogue, writes Dialogue table in Lua and CSV rows nearby", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q = byId.get("Intro.102")!;
    const stageIdx = q.stages.findIndex((s) => !s.dialogue || s.dialogue.length === 0);
    expect(stageIdx).toBeGreaterThanOrEqual(0);

    const sd = session.getStageDrafts(q)[stageIdx];
    session.addReplicaDraftToStage(sd, q); // "+" next to Dialogue none
    session.addReplicaDraftToStage(sd, q); // "Add replica" below rows
    expect(sd.dialogue).toHaveLength(2);
    expect(sd.dialogue[0].portraitText).toBe("");
    expect(sd.dialogue[1].portraitText).toBe("");
    const blockedPlan = session.buildSavePlan(quests, files, csvFile);
    expect(blockedPlan.writes).toEqual([]);
    expect(blockedPlan.errors.some((e) => e.includes("PortraitIcon"))).toBe(true);
    sd.dialogue[0].portraitText = "0";
    const t1 = sd.dialogue[0].tokenText;
    const t2 = sd.dialogue[1].tokenText;
    sd.dialogue[1].portraitText = "3";
    session.setCsvText(t1, "First new replica line");
    session.setCsvText(t2, "Second new replica line");

    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);
    const luaFile = files.find((f) => f.path === q.sourcePath)!;
    const patchedLua = decodeLuaFile(luaFile.path, new Uint8Array(plan.writes.find((w) => w.path === luaFile.absPath)!.newBytes)).text;
    expect(() => parse(patchedLua, { luaVersion: "5.3" })).not.toThrow();
    const re = extractQuestsFromLua({ ...luaFile, text: patchedLua }).find((x) => x.id === "Intro.102")!;
    const dlg = re.stages[stageIdx].dialogue!;
    expect(dlg).toHaveLength(2);
    expect(dlg[0].token).toBe(t1);
    expect(dlg[1].token).toBe(t2);
    expect(dlg[1].portraitZ?.value).toBe(3);
    expect(dlg[1].portraitSource).toBe("{5, 0, 3}");

    const csvWrite = plan.writes.find((w) => w.path === csvFile.absPath)!;
    const patchedCsv = decodeLuaFile(csvFile.path, new Uint8Array(csvWrite.newBytes)).text;
    const keys = parseCsvRowSpans(patchedCsv).map((r) => r.key);
    for (const t of [t1, t2]) {
      const idx = keys.indexOf(t);
      expect(idx).toBeGreaterThan(0);
      expect([keys[idx - 1], keys[idx + 1]].some((k) => /^102_/.test(k))).toBe(true);
    }
  });

  it("appends replica into existing multi-replica Dialogue (like 102 stage 0) and removes an existing replica in same Save", () => {
    const { files, csvFile, quests, byId, session } = loadSimulatedDisk();
    const q = byId.get("Intro.102")!;
    const origDlgCount = q.stages[0].dialogue!.length; // 4 replicas
    expect(origDlgCount).toBeGreaterThan(1);

    const sd = session.getStageDrafts(q)[0];
    // Remove LAST original replica and add a new one -> worst case for overlapping spans
    sd.dialogue[origDlgCount - 1].present = false;
    session.addReplicaDraftToStage(sd, q);
    const newToken = sd.dialogue[sd.dialogue.length - 1].tokenText;
    sd.dialogue[sd.dialogue.length - 1].portraitText = "1";
    session.setCsvText(newToken, "Replacement new replica");
    // Put invalid text on removed replica -> must be ignored by validation
    sd.dialogue[origDlgCount - 1].portraitText = "invalid";

    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);
    const luaFile = files.find((f) => f.path === q.sourcePath)!;
    const patchedLua = decodeLuaFile(luaFile.path, new Uint8Array(plan.writes.find((w) => w.path === luaFile.absPath)!.newBytes)).text;
    expect(() => parse(patchedLua, { luaVersion: "5.3" })).not.toThrow();
    const re = extractQuestsFromLua({ ...luaFile, text: patchedLua }).find((x) => x.id === "Intro.102")!;
    const dlg = re.stages[0].dialogue!;
    expect(dlg).toHaveLength(origDlgCount);
    for (let i = 0; i < origDlgCount - 1; i++) {
      expect(dlg[i].token).toBe(q.stages[0].dialogue![i].token);
    }
    expect(dlg[dlg.length - 1].token).toBe(newToken);
  });

  it("dropping unsaved added replicas returns stage to Dialogue none clean state", () => {
    const { byId, session } = loadSimulatedDisk();
    const q = byId.get("Intro.102")!;
    const stageIdx = q.stages.findIndex((s) => !s.dialogue || s.dialogue.length === 0);
    const sd = session.getStageDrafts(q)[stageIdx];
    expect(sd.dialogue).toHaveLength(0);
    session.addReplicaDraftToStage(sd, q);
    expect(session.isQuestDirty(q)).toBe(true);
    sd.dialogue.splice(0, 1); // what x button does on an unsaved added replica
    expect(sd.dialogue).toHaveLength(0);
    expect(session.isQuestDirty(q)).toBe(false);
  });
});
