import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parse } from "luaparse";
import { decodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { parseNarrativeCsv } from "../data/csv";
import { DraftSession } from "../model/draftStore";
import type { LoadedFile, QuestDefinition } from "../lua/types";

const projectRoot = resolve(process.cwd(), "..");

function setupDiskAndSession() {
  const dir = join(projectRoot, "Content/Lua/200_GameProgress/10_Intro");
  const paths = [
    join(projectRoot, "Content/Lua/190_GameProgress.lua"),
    ...readdirSync(dir).filter((n) => n.endsWith(".lua")).map((n) => join(dir, n)),
  ];
  const files: LoadedFile[] = paths.map((p) => {
    const raw = new Uint8Array(readFileSync(p));
    return {
      ...decodeLuaFile(relative(projectRoot, p).split("\\").join("/"), raw),
      absPath: p.split("\\").join("/"),
      hash: hashBytes(raw),
    };
  });
  const csvRaw = new Uint8Array(readFileSync(join(projectRoot, "Content/Localization/NarrativeDialogs.csv")));
  const csvFile: LoadedFile = {
    ...decodeLuaFile("Content/Localization/NarrativeDialogs.csv", csvRaw),
    absPath: join(projectRoot, "Content/Localization/NarrativeDialogs.csv").split("\\").join("/"),
    hash: hashBytes(csvRaw),
  };

  // Simulate on-disk bytes for all files
  const disk = new Map<string, Uint8Array>();
  for (const f of [...files, csvFile]) {
    disk.set(f.absPath, new Uint8Array(readFileSync(join(projectRoot, f.path))));
  }

  const quests: QuestDefinition[] = [];
  for (const f of files) quests.push(...extractQuestsFromLua(f));
  const byId = new Map(quests.map((q) => [q.id, q]));
  const session = new DraftSession(parseNarrativeCsv(csvFile.text));

  let seq = 0;
  function simulateSave(plan: { writes: { path: string; newBytes: number[] }[] }) {
    const hashes: Record<string, string> = {};
    for (const w of plan.writes) {
      const bytes = new Uint8Array(w.newBytes);
      disk.set(w.path, bytes);
      hashes[w.path] = hashBytes(bytes);
      void seq++;
    }
    return hashes;
  }

  return { files, csvFile, quests, byId, session, simulateSave };
}

function hashBytes(b: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < b.length; i++) h = (Math.imul(h ^ b[i], 0x01000193)) >>> 0;
  return h.toString(16);
}

describe("non-resetting baseline across multiple Saves", () => {
  it("second Save preserves earlier saved CSV edits in shared CSV and Lua edits on same file, and skips redundant writes", () => {
    const { files, csvFile, quests, byId, session, simulateSave } = setupDiskAndSession();

    // Save #1: edit quest A title CSV text and stage 0 Marker3D
    const qA = byId.get("Intro.102")!;
    const qB = byId.get("Intro.104")!;
    session.setCsvText(qA.titleToken!, "Saved title A from pass 1");
    session.getStageDrafts(qA)[0].marker3dText = "11";

    const plan1 = session.buildSavePlan(quests, files, csvFile);
    expect(plan1.errors).toEqual([]);
    const h1 = simulateSave(plan1);
    session.markSaved(files, csvFile, h1, plan1.plannedTexts);

    expect(session.isQuestDirty(qA)).toBe(false);
    expect(session.dirtyQuestIds(quests).size).toBe(0);

    // Pressing Save immediately with no new edits writes nothing
    const redundant = session.buildSavePlan(quests, files, csvFile);
    expect(redundant.writes).toEqual([]);

    // Save #2: edit different CSV token (quest B hint) and another stage Marker3D on quest A
    session.setCsvText(qB.stages[0].hint!.token!, "Saved hint B from pass 2");
    session.getStageDrafts(qA)[0].marker3dText = "12";
    expect(session.isQuestDirty(qA)).toBe(true);
    expect(session.isQuestDirty(qB)).toBe(true);

    const plan2 = session.buildSavePlan(quests, files, csvFile);
    expect(plan2.errors).toEqual([]);
    const csvWrite2 = plan2.writes.find((w) => w.path === csvFile.absPath)!;
    expect(csvWrite2, "CSV must be written on pass 2 with combined edits").toBeDefined();
    expect(csvWrite2.expectedHash).toBe(csvFile.hash); // hash from pass 1

    // Verify CSV text written on pass 2 contains BOTH pass 1 and pass 2 texts
    const csvOutText = new TextDecoder("utf-8").decode(new Uint8Array(csvWrite2.newBytes));
    const csvMap = parseNarrativeCsv(csvOutText);
    expect(csvMap.get(qA.titleToken!)).toBe("Saved title A from pass 1");
    expect(csvMap.get(qB.stages[0].hint!.token!)).toBe("Saved hint B from pass 2");

    const luaWrite2 = plan2.writes.find((w) => w.path === files.find((f) => f.path === qA.sourcePath)!.absPath)!;
    const luaOutText = decodeLuaFile("x", new Uint8Array(luaWrite2.newBytes)).text;
    expect(() => parse(luaOutText, { luaVersion: "5.3" })).not.toThrow();
    const reA = extractQuestsFromLua({
      ...files.find((f) => f.path === qA.sourcePath)!,
      text: luaOutText,
    }).find((x) => x.id === "Intro.102")!;
    expect(reA.stages[0].marker3d?.value).toBe(12);
  });

  it("updates file hashes in markSaved so next Save expectedHash matches disk state", () => {
    const { files, csvFile, quests, byId, session, simulateSave } = setupDiskAndSession();
    const q = byId.get("Intro.101")!;
    const f = files.find((x) => x.path === q.sourcePath)!;
    const origHash = f.hash;
    session.getStageDrafts(q)[0].marker3dText = "77";
    const p1 = session.buildSavePlan(quests, files, csvFile);
    const hashes1 = simulateSave(p1);
    session.markSaved(files, csvFile, hashes1, p1.plannedTexts);
    expect(f.hash).not.toBe(origHash);
    expect(f.hash).toBe(hashes1[f.absPath]);

    session.getStageDrafts(q)[0].marker3dText = "78";
    const p2 = session.buildSavePlan(quests, files, csvFile);
    expect(p2.writes[0].expectedHash).toBe(f.hash);
  });
});

describe("Undo/Redo surviving Save", () => {
  it("undo after Save marks dirty against lastSaved and next Save reverts Lua and CSV on disk; redo returns clean saved state", () => {
    const { files, csvFile, quests, byId, session, simulateSave } = setupDiskAndSession();
    const q = byId.get("Intro.101")!;
    const titleToken = q.titleToken!;
    const origMarker = q.stages[0].marker3d?.value ?? null;
    const origCsv = session.getCsvText(titleToken);

    // Edit 1 + checkpoint, then Save #1
    session.checkpoint();
    session.getStageDrafts(q)[0].marker3dText = "55";
    session.setCsvText(titleToken, "Changed before save");
    const p1 = session.buildSavePlan(quests, files, csvFile);
    session.markSaved(files, csvFile, simulateSave(p1), p1.plannedTexts);

    expect(session.isQuestDirty(q)).toBe(false);
    expect(session.canUndo).toBe(true); // Undo is NOT dead after Save

    // Undo after Save -> restores draft values from before Edit 1, dirty vs lastSaved
    expect(session.undo()).toBe(true);
    expect(session.getStageDrafts(q)[0].marker3dText).toBe(origMarker === null ? "" : String(origMarker));
    expect(session.getCsvText(titleToken)).toBe(origCsv);
    expect(session.isQuestDirty(q)).toBe(true); // asterisk comes back after undo

    // Save undone state -> Lua and CSV on disk return to pre-save values
    const pRevert = session.buildSavePlan(quests, files, csvFile);
    expect(pRevert.errors).toEqual([]);
    const luaFile = files.find((f) => f.path === q.sourcePath)!;
    const reLua = extractQuestsFromLua({
      ...luaFile,
      text: decodeLuaFile("x", new Uint8Array(pRevert.writes.find((w) => w.path === luaFile.absPath)!.newBytes)).text,
    }).find((x) => x.id === "Intro.101")!;
    expect(reLua.stages[0].marker3d?.value ?? null).toBe(origMarker);
    const reCsv = parseNarrativeCsv(
      decodeLuaFile("c", new Uint8Array(pRevert.writes.find((w) => w.path === csvFile.absPath)!.newBytes)).text,
    );
    expect(reCsv.get(titleToken)).toBe(origCsv);

    // Redo after undo -> returns to saved state, dirty clears because equals lastSaved
    expect(session.redo()).toBe(true);
    expect(session.getStageDrafts(q)[0].marker3dText).toBe("55");
    expect(session.getCsvText(titleToken)).toBe("Changed before save");
    expect(session.isQuestDirty(q)).toBe(false);
  });

  it("supports deep-cloned structural snapshots across Save (stage removal + added stage + Hint toggle)", () => {
    const { files, csvFile, quests, byId, session } = setupDiskAndSession();
    const q = byId.get("Intro.102")!;

    session.checkpoint();
    session.removeStage(q, 1);
    session.addStageDraft(q);
    session.getStageDrafts(q)[0].hintPresent = false;

    expect(session.isQuestDirty(q)).toBe(true);
    const p1 = session.buildSavePlan(quests, files, csvFile);
    expect(p1.errors).toEqual([]);
    session.markSaved(files, csvFile, {}, p1.plannedTexts);
    expect(session.isQuestDirty(q)).toBe(false);

    expect(session.undo()).toBe(true);
    expect(session.isStageRemoved(q, 1)).toBe(false);
    expect(session.getAddedStageDrafts(q)).toHaveLength(0);
    expect(session.getStageDrafts(q)[0].hintPresent).toBe(true);
    expect(session.isQuestDirty(q)).toBe(true); // differs from lastSaved

    // Mutating restored draft must NOT corrupt stored snapshots (deep clone check)
    session.getStageDrafts(q)[0].hintTokenText = "mutated_again";
    expect(session.redo()).toBe(true);
    expect(session.isStageRemoved(q, 1)).toBe(true);
    expect(session.getAddedStageDrafts(q)).toHaveLength(1);
    expect(session.getStageDrafts(q)[0].hintPresent).toBe(false);
    expect(session.isQuestDirty(q)).toBe(false); // back to lastSaved state
  });

  it("coalesces rapid input bursts on the same key into one undo step and does not corrupt snapshots when typing after undo", () => {
    const { byId, session } = setupDiskAndSession();
    const q = byId.get("Intro.101")!;
    const draft = session.getStageDrafts(q)[0];

    session.checkpointForInput("marker:Intro.101:0");
    draft.marker3dText = "1";
    session.checkpointForInput("marker:Intro.101:0");
    draft.marker3dText = "12";
    session.checkpointForInput("marker:Intro.101:0");
    draft.marker3dText = "123";

    expect(session.canUndo).toBe(true);
    expect(session.undo()).toBe(true);
    // After single undo, value must be back to initial original value, not intermediate "12" or "123"
    const origMarkerText = q.stages[0].marker3d ? String(q.stages[0].marker3d.value) : "";
    expect(session.getStageDrafts(q)[0].marker3dText).toBe(origMarkerText);
    expect(session.canUndo).toBe(false); // only one checkpoint was pushed
    void q;
  });
});
