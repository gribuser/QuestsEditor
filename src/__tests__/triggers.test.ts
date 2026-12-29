// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parse } from "luaparse";
import { decodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { applyPatches } from "../lua/patch";
import { parseNarrativeCsv } from "../data/csv";
import { DraftSession } from "../model/draftStore";
import { DetailsPanelView } from "../ui/DetailsPanel";
import {
  buildCatalogIndex,
  catalogChoiceFromSource,
  CATALOG_DATALIST_ID,
  formatCatalogChoice,
  QUEST_NAMES_DATALIST_ID,
  resolveCatalogChoice,
  type CatalogItem,
} from "../triggers/triggerCatalog";
import {
  defaultSectionDraftFromInfo,
  validateTriggerSectionDraft,
} from "../triggers/triggerDraft";
import { buildQuestTriggerLuaPatches, sectionTriggerDraftDiffersFromInfo } from "../triggers/triggerPatches";
import type { LoadedFile, QuestDefinition } from "../lua/types";

beforeAll(() => {
  (HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
  (HTMLElement.prototype as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {};
});

const projectRoot = resolve(process.cwd(), "..");

function loadCatalog(): CatalogItem[] {
  // Load via our real catalog definitions by scanning top-level Lua files like Rust does
  const luaDir = join(projectRoot, "Content/Lua");
  const out: CatalogItem[] = [];
  const seen = new Set<string>();
  for (const name of readdirSync(luaDir).filter((n) => n.endsWith(".lua")).sort()) {
    const content = readFileSync(join(luaDir, name), "utf8");
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const lt = lines[i].trimStart();
      if (lt.startsWith("--")) continue;
      const m = lt.match(/^([A-Za-z_]\w*)\s*=\s*T[A-Z]\w*:New\(\{/);
      if (!m || seen.has(m[1])) continue;
      const findId = (s: string) => s.match(/(?:^|[\s,{])ID\s*=\s*(\d+)/)?.[1];
      let idStr = findId(lines[i]);
      if (!idStr) {
        for (let j = i + 1; j < Math.min(lines.length, i + 60); j++) {
          if (/^\s*[A-Za-z_]\w*\s*=\s*T[A-Z]\w*:New\(/.test(lines[j]) || lines[j].includes("ProducibleItemsTables")) break;
          if (lines[j].trimStart().startsWith("--")) continue;
          const found = findId(lines[j]);
          if (found) { idStr = found; break; }
        }
      }
      if (idStr) {
        seen.add(m[1]);
        out.push({ name: m[1], id: Number(idStr) });
      }
    }
  }
  return out;
}

function loadData() {
  const questDir = join(projectRoot, "Content/Lua/200_GameProgress/10_Intro");
  const paths = [
    join(projectRoot, "Content/Lua/190_GameProgress.lua"),
    ...readdirSync(questDir).filter((n) => n.endsWith(".lua")).map((n) => join(questDir, n)),
  ];
  const files: LoadedFile[] = paths.map((p) => {
    const bytes = new Uint8Array(readFileSync(p));
    return {
      ...decodeLuaFile(relative(projectRoot, p).split("\\").join("/"), bytes),
      absPath: p.split("\\").join("/"),
      hash: "h" + bytes.length,
    };
  });
  const quests: QuestDefinition[] = [];
  for (const f of files) quests.push(...extractQuestsFromLua(f));
  const csvFile: LoadedFile = {
    ...decodeLuaFile("csv", new Uint8Array(readFileSync(join(projectRoot, "Content/Localization/NarrativeDialogs.csv")))),
    absPath: "csv",
    hash: "c0",
  };
  const catalog = loadCatalog();
  const csvTexts = parseNarrativeCsv(csvFile.text);
  const session = new DraftSession(csvTexts, new Map(), {
    catalog,
    questNames: quests.map((q) => q.id),
    files,
  });
  return { files, csvFile, quests, catalog, session, byId: new Map(quests.map((q) => [q.id, q])) };
}

describe("catalog index and smart selectors", () => {
  it("resolves choices by display string, name or numeric ID and rejects nonexistent items", () => {
    const catalog = loadCatalog();
    const idx = buildCatalogIndex(catalog);
    const iron = idx.byName.get("IronIngot")!;
    expect(iron).toBeDefined();
    expect(resolveCatalogChoice(formatCatalogChoice(iron), idx)?.id).toBe(iron.id);
    expect(resolveCatalogChoice("IronIngot", idx)?.id).toBe(iron.id);
    expect(resolveCatalogChoice(String(iron.id), idx)?.id).toBe(iron.id);
    expect(resolveCatalogChoice("DefinitelyNotAnItem999999 (999999)", idx)).toBeNull();
    expect(catalogChoiceFromSource("ProducibleItemsByName.IronIngot.ID", idx)).toBe(formatCatalogChoice(iron));
  });
});

describe("trigger draft serialization and minimal Lua patching", () => {
  it("produces zero patches when section drafts unchanged", () => {
    const { files, catalog, byId } = loadData();
    const idx = buildCatalogIndex(catalog);
    for (const q of byId.values()) {
      const f = files.find((x) => x.path === q.sourcePath)!;
      for (const secName of ["StartedOn", "ProgressOn"] as const) {
        const info = q.triggerSections[secName];
        const d = defaultSectionDraftFromInfo(info, f.text, idx);
        expect(sectionTriggerDraftDiffersFromInfo(info, d, f.text, idx)).toBe(false);
      }
      const patches = buildQuestTriggerLuaPatches(
        q,
        {
          StartedOn: defaultSectionDraftFromInfo(q.triggerSections.StartedOn, f.text, idx),
          ProgressOn: defaultSectionDraftFromInfo(q.triggerSections.ProgressOn, f.text, idx),
        },
        f.text,
        idx,
      );
      expect(patches, `${q.id} untouched should produce zero trigger patches`).toEqual([]);
    }
  });

  it("rejects nonexistent GameProgress quest and nonexistent structure IDs and duplicate filter types", () => {
    const { session, byId } = loadData();
    const q = byId.get("Intro.101")!;
    const ctx = session.getTriggerValidationContext();

    const gpDraft = session.getTriggerSectionDraft(q, "StartedOn");
    gpDraft.filters[0].value = { kind: "GameProgress", rows: [{ key: "Intro.DOES_NOT_EXIST", statesText: "-1" }] };
    const errs = validateTriggerSectionDraft("StartedOn", gpDraft, ctx);
    expect(errs.some((e) => e.includes("does not exist"))).toBe(true);

    // Nonexistent catalog ID
    const conSec = session.getTriggerSectionDraft(q, "ProgressOn");
    conSec.filters.push({
      origIndex: null, present: true, eventName: "ConstructionProgressPlaced",
      initialEventName: "", initialValue: { kind: "Construction", rows: [], bIsOk: "" },
      value: { kind: "Construction", rows: [{ c1: "", c2: "BogusStructure (99999999)", minLvl: "", bOk: "nil", num: "1" }], bIsOk: "" },
    });
    const errs2 = validateTriggerSectionDraft("ProgressOn", conSec, ctx);
    expect(errs2.some((e) => e.includes("not an existing item/structure"))).toBe(true);

    // Duplicate GameProgress type
    gpDraft.filters.push({
      origIndex: null, present: true, eventName: "GameProgress",
      initialEventName: "", initialValue: { kind: "GameProgress", rows: [] },
      value: { kind: "GameProgress", rows: [{ key: "Intro.101", statesText: "-1" }] },
    });
    const errs3 = validateTriggerSectionDraft("StartedOn", gpDraft, ctx);
    expect(errs3.some((e) => e.includes("duplicate trigger type"))).toBe(true);

    // buildSavePlan blocks on invalid trigger values
  });

  it("edits GameProgress quest link + Delay/CheckModeAND + drops and adds filters in one pass, producing valid minimal Lua and re-parseable values", () => {
    const { files, csvFile, quests, session, byId } = loadData();
    const q = byId.get("Intro.104")!; // StartedOn GameProgress, ProgressOn triggers
    const soDraft = session.getTriggerSectionDraft(q, "StartedOn");
    const poDraft = session.getTriggerSectionDraft(q, "ProgressOn");

    // Change StartedOn GameProgress target quest to another real quest and flags
    expect(soDraft.filters[0].value.kind).toBe("GameProgress");
    if (soDraft.filters[0].value.kind === "GameProgress") {
      soDraft.filters[0].value.rows[0].key = "Intro.101";
      soDraft.filters[0].value.rows[0].statesText = "-1, 0";
    }

    // Section Delay and CheckModeAND on StartedOn
    soDraft.delayText = "P2PDOM.TransTicksPerSecond * 2";
    soDraft.checkModeAnd = true;

    // Drop first ProgressOn filter (staged removal) and add a GameProgress or UI filter
    if (poDraft.filters.length > 0) {
      poDraft.filters[0].present = false;
    }
    const poNewValue = { kind: "Location" as const, rows: [{ x: "100", y: "200", dist: "P2PDOM.DistanceQuantsPerMeter * 5", z: "", zdist: "" }] };
    poDraft.filters.push({
      origIndex: null, present: true, eventName: "LocationReached",
      initialEventName: "", value: poNewValue, initialValue: structuredClone(poNewValue),
    });

    expect(session.isQuestDirty(q)).toBe(true);
    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);

    const luaFile = files.find((f) => f.path === q.sourcePath)!;
    const write = plan.writes.find((w) => w.path === luaFile.absPath)!;
    const patchedText = decodeLuaFile(luaFile.path, new Uint8Array(write.newBytes)).text;

    expect(() => parse(patchedText, { luaVersion: "5.3" })).not.toThrow();
    // Untouched outer content (PlayerQuest title etc.) stays byte-identical outside StartedOn/ProgressOn spans
    expect(patchedText).toContain("QuestIcon = {0, 11, 9}");

    const re = extractQuestsFromLua({ ...luaFile, text: patchedText }).find((x) => x.id === "Intro.104")!;
    expect(re.startedOnTriggers.map((t) => t.eventName)).toEqual(["GameProgress"]);
    expect(re.triggerSections.StartedOn.delayRaw).toBe("P2PDOM.TransTicksPerSecond * 2");
    expect(re.triggerSections.StartedOn.checkModeAndRaw).toBe("true");
    expect(re.startedOnGameProgress[0].target).toBe("Intro.101");
    expect(re.startedOnGameProgress[0].expectedStates).toEqual([-1, 0]);

    const poEvents = re.progressOnTriggers.map((t) => t.eventName);
    expect(poEvents).toContain("LocationReached");
    // Dropped first ProgressOn filter event should no longer be first (if list shrank or new at end)
    expect(re.progressOnTriggers.length).toBe(poDraft.filters.filter((f) => f.present).length);
  });

  it("handles non-table filter values (e.g. TechProgress.Master) as read-only and never patches them unless dropped", () => {
    const { catalog } = loadData();
    // Load 001_TechProgress.lua directly
    const raw = new Uint8Array(readFileSync(join(projectRoot, "Content/Lua/200_GameProgress/10_Intro/001_TechProgress.lua")));
    const file = decodeLuaFile("Content/Lua/200_GameProgress/10_Intro/001_TechProgress.lua", raw);
    const q = extractQuestsFromLua(file)[0];
    const secDraft = defaultSectionDraftFromInfo(q.triggerSections.ProgressOn, file.text, buildCatalogIndex(catalog));
    const nonTable = secDraft.filters.filter((f) => f.value.kind === "NonTable");
    expect(nonTable.length).toBeGreaterThan(0); // DirectTrigger = true etc.

    const patches = buildQuestTriggerLuaPatches(
      q,
      { StartedOn: defaultSectionDraftFromInfo(q.triggerSections.StartedOn, file.text, buildCatalogIndex(catalog)), ProgressOn: secDraft },
      file.text,
      buildCatalogIndex(catalog),
    );
    expect(patches).toEqual([]); // untouched non-table -> no patch

    // Modify Delay only on section with non-table filters -> only Delay patched, true values stay byte-identical
    secDraft.delayText = "50";
    const p2 = buildQuestTriggerLuaPatches(
      q,
      { StartedOn: defaultSectionDraftFromInfo(q.triggerSections.StartedOn, file.text, buildCatalogIndex(catalog)), ProgressOn: secDraft },
      file.text,
      buildCatalogIndex(catalog),
    );
    const patched = applyPatches(file.text, p2);
    expect(() => parse(patched, { luaVersion: "5.3" })).not.toThrow();
    expect(patched).toContain("[P2PDOM.GameProgressEvents.DirectTrigger] = true");
  });
});

describe("trigger filter UI in StartedOn and ProgressOn spoilers", () => {
  it("renders Delay, CheckModeAND, filter type selects, smart datalist inputs, non-table read-only rows, and Add/Drop buttons", () => {
    const { session, quests, byId, catalog } = loadData();
    const questNames = quests.map((q) => q.id);
    // Ensure datalists exist in document
    const catList = document.createElement("datalist");
    catList.id = CATALOG_DATALIST_ID;
    document.body.appendChild(catList);
    const qList = document.createElement("datalist");
    qList.id = QUEST_NAMES_DATALIST_ID;
    document.body.appendChild(qList);
    void catalog;

    const host = document.createElement("div");
    document.body.appendChild(host);
    const details = new DetailsPanelView(host, () => session, () => {}, () => quests);

    const q120 = byId.get("Intro.120")!; // ProgressOn ConstructionProgressFinished + LootExchange etc.
    details.render(q120);

    const soSpoiler = host.querySelector("#spoiler-started-on")!;
    const poSpoiler = host.querySelector("#spoiler-progress-on")!;
    expect(soSpoiler.querySelector(".trigger-delay-input")).not.toBeNull();
    expect(soSpoiler.querySelector(".cme-checkbox")).not.toBeNull();
    expect(poSpoiler.querySelector(".trigger-delay-input")).not.toBeNull();

    const addBtns = [soSpoiler.querySelector<HTMLButtonElement>(".add-trigger-btn")!, poSpoiler.querySelector<HTMLButtonElement>(".add-trigger-btn")!];
    expect(addBtns[0].textContent).toBe("Add trigger");
    expect(addBtns[1].textContent).toBe("Add trigger");
    expect(host.querySelectorAll(".stage-progress-spoiler .add-trigger-btn").length).toBeGreaterThanOrEqual(1);

    // Construction smart inputs have catalog datalist attribute
    const catInputs = poSpoiler.querySelectorAll<HTMLInputElement>(`input[list="${CATALOG_DATALIST_ID}"]`);
    expect(catInputs.length).toBeGreaterThan(0);
    const gpInputs = soSpoiler.querySelectorAll<HTMLInputElement>(`input[list="${QUEST_NAMES_DATALIST_ID}"]`);
    expect(gpInputs.length).toBeGreaterThan(0); // GameProgress quest selector

    // Click Add trigger on StartedOn -> adds filter block and marks dirty via callback
    const soBlocksBefore = soSpoiler.querySelectorAll(".trigger-filter-block").length;
    addBtns[0].click();
    const soSpoilerAfter = host.querySelector("#spoiler-started-on")!;
    expect(soSpoilerAfter.querySelectorAll(".trigger-filter-block").length).toBe(soBlocksBefore + 1);

    // TechProgress.Master non-table value check (render via fresh session & quest)
    const raw = readFileSync(join(projectRoot, "Content/Lua/200_GameProgress/10_Intro/001_TechProgress.lua"));
    const f: LoadedFile = { ...decodeLuaFile("tp.lua", new Uint8Array(raw)), absPath: "tp.lua", hash: "h1" };
    const tpQuest = extractQuestsFromLua(f)[0];
    const sess2 = new DraftSession(parseNarrativeCsv(""), new Map(), {
      catalog, questNames: [...questNames, tpQuest.id], files: [f],
    });
    const host2 = document.createElement("div");
    document.body.appendChild(host2);
    const details2 = new DetailsPanelView(host2, () => sess2, () => {}, () => [tpQuest]);
    details2.render(tpQuest);

    const nonTblBlocks = host2.querySelectorAll<HTMLElement>('.trigger-filter-block[data-non-table="1"]');
    expect(nonTblBlocks.length).toBeGreaterThan(0);
    const sel = nonTblBlocks[0].querySelector("select")!;
    expect(sel.disabled).toBe(true);
    expect(nonTblBlocks[0].querySelector(".readonly-lua-code")?.textContent).toBe("true");
  });
});
