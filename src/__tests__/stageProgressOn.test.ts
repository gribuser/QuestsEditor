// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "luaparse";
import { decodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { parseNarrativeCsv } from "../data/csv";
import { DraftSession } from "../model/draftStore";
import { DetailsPanelView } from "../ui/DetailsPanel";
import type { LoadedFile } from "../lua/types";

beforeAll(() => {
  (HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
  (HTMLElement.prototype as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {};
});

const projectRoot = resolve(process.cwd(), "..");

function setupForFile(fileName: string) {
  const p = join(projectRoot, "Content/Lua/200_GameProgress/10_Intro", fileName);
  const f: LoadedFile = {
    ...decodeLuaFile("Content/Lua/200_GameProgress/10_Intro/" + fileName, new Uint8Array(readFileSync(p))),
    absPath: p.split("\\").join("/"),
    hash: "h1",
  };
  const quests = extractQuestsFromLua(f);
  const csvBytes = new Uint8Array(readFileSync(join(projectRoot, "Content/Localization/NarrativeDialogs.csv")));
  const csvFile: LoadedFile = {
    ...decodeLuaFile("csv", csvBytes), absPath: "csv", hash: "c1",
  };
  const csvTexts = parseNarrativeCsv(csvFile.text);
  // Build small real catalog from data items needed
  const catalog = [
    { name: "Energy", id: 64 },
    { name: "SmallKiln", id: 1 },
  ];
  void catalog;
  const session = new DraftSession(csvTexts, new Map(), {
    catalog: [{ name: "Energy", id: 64 }, { name: "Cradle_BaseClass", id: 280 }],
    questNames: quests.map((q) => q.id),
  });
  return { file: f, quests, session, csvFile };
}

describe("stage ProgressOn reuse in drafts and Save", () => {
  it("parses stage progressOnSection and edits it with dirty tracking and minimal non-overlapping patches", () => {
    const { file, quests, session, csvFile } = setupForFile("101_Movement.lua");
    const q = quests[0];
    const stage1 = q.stages[1];
    expect(stage1.progressOnSection.triggers.map((t) => t.eventName)).toContain("LocationReached");

    // Edit Delay on stage 2 ProgressOn and add a filter on it; also clear RiseStateFlags on same stage (removal patch!)
    const sd = session.getStageDrafts(q)[1];
    expect(sd.progressOnTrigger).toBeDefined();
    sd.progressOnTrigger.delayText = "P2PDOM.TransTicksPerSecond * 3";
    sd.progressOnTrigger.checkModeAnd = true;
    sd.riseStateFlagsText = ""; // remove RiseStateFlags field line in same stage
    const beforeCount = sd.progressOnTrigger.filters.filter((f) => f.present).length;
    sd.progressOnTrigger.filters.push({
      origIndex: null, present: true, eventName: "DirectTrigger",
      initialEventName: "",
      value: { kind: "Direct" },
      initialValue: { kind: "Direct" },
    });
    void beforeCount;

    expect(session.isQuestDirty(q)).toBe(true);
    const plan = session.buildSavePlan([q], [file], csvFile);
    expect(plan.errors).toEqual([]);
    const w = plan.writes.find((x) => x.path === file.absPath)!;
    const patched = decodeLuaFile("p", new Uint8Array(w.newBytes)).text;
    expect(() => parse(patched, { luaVersion: "5.3" })).not.toThrow();

    const re = extractQuestsFromLua({ ...file, text: patched })[0];
    const reStage1 = re.stages[1];
    expect(reStage1.progressOnSection.delayRaw).toBe("P2PDOM.TransTicksPerSecond * 3");
    expect(reStage1.progressOnSection.checkModeAndRaw).toBe("true");
    expect(reStage1.riseStateFlags).toBeNull();
    const evNames = reStage1.progressOnSection.triggers.map((t) => t.eventName);
    expect(evNames).toContain("LocationReached");
    expect(evNames).toContain("DirectTrigger");
  });

  it("writes ProgressOn for added non-first stage and skips removed stages inner trigger patches", () => {
    const { file, quests, session, csvFile } = setupForFile("101_Movement.lua");
    const q = quests[0];

    session.addStageDraft(q);
    const addedIdx = session.getAddedStageDrafts(q).length - 1;
    const addedDraft = session.getAddedStageDrafts(q)[addedIdx];
    addedDraft.marker3dText = "9";
    addedDraft.progressOnTrigger.delayText = "100";
    addedDraft.progressOnTrigger.filters.push({
      origIndex: null, present: true, eventName: "DirectTrigger",
      initialEventName: "", value: { kind: "Direct" }, initialValue: { kind: "Direct" },
    });

    const plan = session.buildSavePlan([q], [file], csvFile);
    expect(plan.errors).toEqual([]);
    const w = plan.writes.find((x) => x.path === file.absPath)!;
    const patched = decodeLuaFile("p", new Uint8Array(w.newBytes)).text;
    expect(() => parse(patched, { luaVersion: "5.3" })).not.toThrow();
    const re = extractQuestsFromLua({ ...file, text: patched })[0];
    expect(re.stages[re.stages.length - 1].marker3d?.value).toBe(9);
    expect(re.stages[re.stages.length - 1].progressOnSection.triggers.map((t) => t.eventName)).toContain("DirectTrigger");

    // Removed non-first stage ignores invalid inner trigger draft
    session.removeStage(q, 1);
    session.getStageDrafts(q)[1].progressOnTrigger.delayText = "invalid value with spaces and bad lua (;";
    const plan2 = session.buildSavePlan([q], [file], csvFile);
    expect(plan2.errors).toEqual([]);
  });

  it("Undo restores stage trigger drafts", () => {
    const { quests, session } = setupForFile("101_Movement.lua");
    const q = quests[0];
    session.checkpoint();
    session.getStageDrafts(q)[1].progressOnTrigger.delayText = "999";
    expect(session.isQuestDirty(q)).toBe(true);
    session.undo();
    expect(session.getStageDrafts(q)[1].progressOnTrigger.delayText).toBe("");
    expect(session.isQuestDirty(q)).toBe(false);
  });
});

describe("stage ProgressOn UI spoiler reuse", () => {
  it("renders ProgressOn spoiler below QuestIcon in each stage block using same trigger editor and preserves open stage state", () => {
    const { quests, session } = setupForFile("102_Enter_Cabin.lua");
    const q = quests[0];
    const host = document.createElement("div");
    document.body.appendChild(host);
    let dirtyNotified = 0;
    const details = new DetailsPanelView(host, () => session, () => { dirtyNotified++; }, () => quests);
    details.render(q);

    const stagesContainer = host.querySelector("#spoiler-stages .stages-body, #spoiler-stages .spoiler-body")!;
    const blocks = stagesContainer.querySelectorAll<HTMLElement>(":scope > .stage-block");
    expect(blocks.length).toBeGreaterThan(0);

    // First stage must NOT have ProgressOn spoiler and must NOT have remove button
    expect(blocks[0].querySelector(".stage-progress-spoiler")).toBeNull();
    expect(blocks[0].querySelector(".stage-remove-btn")).toBeNull();
    blocks[1].querySelector<HTMLDetailsElement>(".stage-details")!.open = true;

    for (let bi = 1; bi < blocks.length; bi++) {
      const sp = blocks[bi].querySelector(".stage-progress-spoiler");
      expect(sp, "non-first stage block must have ProgressOn spoiler").not.toBeNull();
      expect(sp!.querySelector(".add-trigger-btn")?.textContent).toBe("Add trigger");
    }

    // Check order: QuestIcon label appears before stage-progress-spoiler inside stage content
    const targetBlockIdx = 1;
    const content = blocks[targetBlockIdx].querySelector(".stage-content")!;
    const qIconLabel = [...content.querySelectorAll<HTMLElement>("label.field-label")].find((l) => l.textContent === "QuestIcon")!;
    const spInStage = content.querySelector(".stage-progress-spoiler")!;
    const pos = qIconLabel.compareDocumentPosition(spInStage);
    expect(Boolean(pos & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

    // Click inner Add trigger -> adds filter row, keeps first stage details open across re-render, marks dirty
    const innerAddBtn = spInStage.querySelector<HTMLButtonElement>(".add-trigger-btn")!;
    const blocksBeforeCount = spInStage.querySelectorAll(".trigger-filter-block").length;
    innerAddBtn.click();

    const blocksAfter = host.querySelectorAll(".stage-block")[targetBlockIdx];
    const spAfter = blocksAfter.querySelector(".stage-progress-spoiler")!;
    expect(spAfter.querySelectorAll(".trigger-filter-block").length).toBe(blocksBeforeCount + 1);
    expect(blocksAfter.querySelector<HTMLDetailsElement>(".stage-details")!.open).toBe(true); // open state preserved!
    expect(dirtyNotified).toBeGreaterThan(0);
  });
});

describe("first stage invariants", () => {
  it("denies removing first stage at model level and blocks Save with error when first stage has no replica", () => {
    const { file, quests, session, csvFile } = setupForFile("102_Enter_Cabin.lua");
    const q = quests[0];

    session.removeStage(q, 0);
    expect(session.isStageRemoved(q, 0)).toBe(false);
    expect(session.isQuestDirty(q)).toBe(false);

    // Remove all replicas from first stage (mark present=false)
    const sd0 = session.getStageDrafts(q)[0];
    for (const d of sd0.dialogue) d.present = false;

    expect(session.isQuestDirty(q)).toBe(true);
    const plan = session.buildSavePlan([q], [file], csvFile);
    expect(plan.writes).toEqual([]);
    expect(plan.errors.some((e) => e.includes("First stage must have at least one replica"))).toBe(true);

    // Restore one replica -> error clears
    sd0.dialogue[0].present = true;
    const plan2 = session.buildSavePlan([q], [file], csvFile);
    expect(plan2.errors).toEqual([]);

    // UI shows red banner and no ProgressOn spoiler on first stage
    const host = document.createElement("div");
    document.body.appendChild(host);
    const details = new DetailsPanelView(host, () => session, () => {}, () => quests);
    sd0.dialogue[0].present = false;
    details.render(q);
    const firstBlock = host.querySelector(".stage-block")!;
    expect(firstBlock.classList.contains("first-stage-invalid")).toBe(true);
    expect(firstBlock.querySelector(".first-stage-replica-error")).not.toBeNull();
    expect(firstBlock.querySelector(".stage-progress-spoiler")).toBeNull();
  });
});
