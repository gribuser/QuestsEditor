// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse as parseLua } from "luaparse";
import { decodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { parseCsvRowSpans, parseNarrativeCsv } from "../data/csv";
import { DraftSession } from "../model/draftStore";
import { normalizeNewQuestRelativeFile, suggestNewQuestRelativeFile } from "../lua/newQuestTemplate";
import { showAddQuestModal, validateNewQuestName } from "../ui/addQuestModal";
import { QuestCanvasView } from "../canvas/QuestCanvas";
import type { LoadedFile, QuestDefinition } from "../lua/types";

beforeAll(() => {
  (HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
  (HTMLElement.prototype as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {};
});

function setupDisk() {
  const projectRoot = resolve(process.cwd(), "..");
  const dir = join(projectRoot, "Content/Lua/200_GameProgress/10_Intro");
  const files: LoadedFile[] = readdirSync(dir)
    .filter((n) => n.endsWith(".lua"))
    .map((n) => {
      const p = join(dir, n);
      return {
        ...decodeLuaFile("Lua/200_GameProgress/10_Intro/" + n, new Uint8Array(readFileSync(p))),
        absPath: p.split("\\").join("/"),
        hash: "h-" + n,
      };
    });
  const quests: QuestDefinition[] = [];
  for (const f of files) quests.push(...extractQuestsFromLua(f));
  const csvPath = join(projectRoot, "Content/Localization/NarrativeDialogs.csv");
  const csvFile: LoadedFile = {
    ...decodeLuaFile("Localization/NarrativeDialogs.csv", new Uint8Array(readFileSync(csvPath))),
    absPath: csvPath.split("\\").join("/"),
    hash: "h-csv",
  };
  const csvTexts = parseNarrativeCsv(csvFile.text);
  const makeSession = () =>
    new DraftSession(csvTexts, new Map(), {
      questNames: quests.map((q) => q.id),
      files,
    });
  return { files, quests, csvFile, csvTexts, makeSession, projectRoot };
}

function markPlanSaved(session: DraftSession, files: LoadedFile[], csvFile: LoadedFile, plan: ReturnType<DraftSession["buildSavePlan"]>) {
  const hashes: Record<string, string> = {};
  for (const w of plan.writes) hashes[w.path] = "saved-" + w.newBytes.length + "-" + Object.keys(hashes).length;
  session.markSaved(files, csvFile, hashes, plan.plannedTexts);
}

describe("quest creation (Add quest)", () => {
  it("creates draft in existing file with StartedOn GameProgress from selected quest and saves idempotently", () => {
    const { files, quests, csvFile, makeSession } = setupDisk();
    const session = makeSession();
    const target = files.find((f) => f.path.endsWith("101_Movement.lua"))!;
    const beforeCount = quests.filter((q) => q.sourcePath === target.path).length;

    const q = session.createQuestDraft({
      id: "Intro.125",
      targetFile: target,
      isNewFile: false,
      startedOnQuestId: "Intro.101",
    });

    expect(session.isAddedQuestId("Intro.125")).toBe(true);
    expect(session.isQuestDirty(q)).toBe(true);
    expect(q.hasPlayerQuest).toBe(true);
    expect(q.titleToken).toBeTruthy();
    expect(q.stages.length).toBe(1);
    expect(q.startedOnGameProgress.map((l) => l.target)).toContain("Intro.101");

    const plan = session.buildSavePlan([...quests, q], files, csvFile);
    expect(plan.errors).toEqual([]);
    const w = plan.writes.find((x) => x.path === target.absPath)!;
    expect(w).toBeDefined();
    const patched = decodeLuaFile("p.lua", new Uint8Array(w.newBytes)).text;
    expect(() => parseLua(patched, { luaVersion: "5.3" })).not.toThrow();
    const re = extractQuestsFromLua({ ...target, text: patched });
    expect(re.filter((x) => x.sourcePath === target.path).length).toBeGreaterThanOrEqual(beforeCount);
    const reNew = re.find((x) => x.id === "Intro.125")!;
    expect(reNew.startedOnGameProgress.some((l) => l.target === "Intro.101")).toBe(true);

    const csvW = plan.writes.find((x) => x.path === csvFile.absPath)!;
    expect(csvW).toBeDefined();
    const patchedCsv = decodeLuaFile(csvFile.path, new Uint8Array(csvW.newBytes)).text;
    const rows = parseCsvRowSpans(patchedCsv);
    const keys = rows.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain(q.titleToken!);
    expect(keys).toContain(session.getStageDrafts(q)[0].hintTokenText.trim());
    expect(keys).toContain(session.getStageDrafts(q)[0].dialogue[0].tokenText.trim());

    // Mark saved -> clean, redundant save writes nothing
    markPlanSaved(session, files, csvFile, plan);
    expect(session.isQuestDirty(q)).toBe(false);
    const plan2 = session.buildSavePlan([...quests, q], files, csvFile);
    expect(plan2.errors).toEqual([]);
    expect(plan2.writes).toEqual([]);

    // CSV-only edit after save -> writes ONLY csv, not lua
    session.setTextForLang("en", q.titleToken!, "My brand new quest title");
    expect(session.isQuestDirty(q)).toBe(true);
    const planCsvOnly = session.buildSavePlan([...quests, q], files, csvFile);
    expect(planCsvOnly.errors).toEqual([]);
    expect(planCsvOnly.writes.some((x) => x.path === target.absPath)).toBe(false);
    expect(planCsvOnly.writes.some((x) => x.path === csvFile.absPath)).toBe(true);
    markPlanSaved(session, files, csvFile, planCsvOnly);
    expect(session.isQuestDirty(q)).toBe(false);

    // Lua field edit on saved new quest -> writes updated block once (no duplicate assignment)
    const rep0 = session.getStageDrafts(q)[0].dialogue[0];
    const newY = rep0.portraitText === "0" ? "1" : "0";
    rep0.portraitText = newY;
    expect(session.isQuestDirty(q)).toBe(true);
    const plan3 = session.buildSavePlan([...quests, q], files, csvFile);
    expect(plan3.errors).toEqual([]);
    const w3 = plan3.writes.find((x) => x.path === target.absPath)!;
    expect(w3).toBeDefined();
    expect(plan3.writes.some((x) => x.path === csvFile.absPath)).toBe(false);
    const patched3 = decodeLuaFile("p3.lua", new Uint8Array(w3.newBytes)).text;
    const occurrences = patched3.split('GameProgress["Intro.125"]').length - 1;
    expect(occurrences).toBe(1);
    expect(() => parseLua(patched3, { luaVersion: "5.3" })).not.toThrow();
    expect(extractQuestsFromLua({ ...target, text: patched3 }).find((x) => x.id === "Intro.125")?.stages[0].dialogue?.[0].portraitZ?.value).toBe(Number(newY));

    // Undo after creation removes quest cleanly
    session.undo();
    expect(session.getAddedQuestDefinitions().length).toBe(0);
    expect(session.isAddedQuestId("Intro.125")).toBe(false);
  });

  it("creates two new quests in a brand-new .lua file with expectedHash empty and valid Lua on write", () => {
    const { files, quests, csvFile, makeSession, projectRoot } = setupDisk();
    const session = makeSession();
    const norm = normalizeNewQuestRelativeFile("221_BrandNewQuestFile.lua");
    expect(norm.ok).toBe(true);
    if (!norm.ok) return;
    const contentPosix = join(projectRoot, "Content").replace(/\\/g, "/");
    const newFile: LoadedFile = {
      path: norm.relPath,
      absPath: contentPosix + "/" + norm.relPath,
      text: "",
      encoding: "utf-8",
      hasBom: true,
      hash: "",
    };

    const q1 = session.createQuestDraft({ id: "Intro.200", targetFile: newFile, isNewFile: true, startedOnQuestId: "Intro.WELCOME" });
    const q2 = session.createQuestDraft({ id: "Intro.201", targetFile: newFile, isNewFile: true, startedOnQuestId: "Intro.200" });

    const plan = session.buildSavePlan([...quests, q1, q2], files, csvFile);
    expect(plan.errors).toEqual([]);
    const w = plan.writes.find((x) => x.path === newFile.absPath)!;
    expect(w).toBeDefined();
    expect(w.expectedHash).toBe("");
    const text = decodeLuaFile("n.lua", new Uint8Array(w.newBytes)).text;
    expect(() => parseLua(text, { luaVersion: "5.3" })).not.toThrow();
    const extracted = extractQuestsFromLua({ ...newFile, text });
    expect(extracted.map((q) => q.id)).toEqual(expect.arrayContaining(["Intro.200", "Intro.201"]));
    expect(extracted.find((q) => q.id === "Intro.201")?.startedOnGameProgress.some((l) => l.target === "Intro.200")).toBe(true);

    markPlanSaved(session, files, csvFile, plan);
    expect(session.isQuestDirty(q1)).toBe(false);
    expect(session.isQuestDirty(q2)).toBe(false);
    // Redundant save skips new file too
    expect(session.buildSavePlan([...quests, q1, q2], files, csvFile).writes).toEqual([]);
  });

  it("blocks Save on invalid new quest fields (e.g. None portrait or bad trigger target)", () => {
    const { files, quests, csvFile, makeSession } = setupDisk();
    const session = makeSession();
    const target = files.find((f) => f.path.endsWith("102_Enter_Cabin.lua"))!;
    const q = session.createQuestDraft({ id: "Intro.300", targetFile: target, isNewFile: false, startedOnQuestId: null });
    // New replica defaults to None portrait -> Save must fail
    const sd = session.getStageDrafts(q)[0];
    session.addReplicaDraftToStage(sd, q);
    const bad = session.buildSavePlan([...quests, q], files, csvFile);
    expect(bad.writes).toEqual([]);
    expect(bad.errors.some((e) => e.includes("PortraitIcon"))).toBe(true);
  });
});

describe("Add quest validation helpers and modal UI", () => {
  it("validates file names and quest names and suggests non-colliding numeric prefixes", () => {
    const ok = normalizeNewQuestRelativeFile("10_Intro/250_Test.lua");
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.relPath).toBe("Lua/200_GameProgress/10_Intro/250_Test.lua");
      expect(ok.prefixNum).toBe(250);
    }
    expect(normalizeNewQuestRelativeFile("Test.lua").ok).toBe(false);
    expect(normalizeNewQuestRelativeFile("Test.txt").ok).toBe(false);
    expect(normalizeNewQuestRelativeFile("../10_Intro/250_Test.lua").ok).toBe(false);
    expect(normalizeNewQuestRelativeFile("Quests/250_Test.lua").ok).toBe(false);

    expect(validateNewQuestName("Intro.101", ["Intro.101"])).not.toBeNull();
    expect(validateNewQuestName("Bootstrap", [])).not.toBeNull();
    expect(validateNewQuestName("Intro.125", ["Intro.101"])).toBeNull();

    const suggestion = suggestNewQuestRelativeFile("Intro.NewOne", ["Lua/200_GameProgress/10_Intro/101_Movement.lua", "Lua/200_GameProgress/10_Intro/104_Take.lua"], "10_Intro");
    expect(suggestion).toBe("10_Intro/105_NewOne.lua");
  });

  it("opens blocking modal, switches filename input on (New file), handles errors and Cancel/Escape", () => {
    const calls: string[] = [];
    let failNext = true;
    const sourceFiles = [
      { path: "Lua/200_GameProgress/10_Intro/101_Movement.lua", absPath: "a1", hash: "h1" },
      { path: "Lua/200_GameProgress/10_Intro/102_Enter_Cabin.lua", absPath: "a2", hash: "h2" },
    ];
    showAddQuestModal({
      existingQuestIds: ["Intro.101"],
      sourceFiles,
      selectedQuestId: "Intro.101",
      defaultTargetPath: sourceFiles[0].path,
      defaultDirRel: "10_Intro",
      onSubmit: (p) => {
        calls.push(p.questName);
        if (failNext) return "Simulated failure";
        return null;
      },
    });

    expect(document.querySelector(".modal-backdrop")).not.toBeNull();
    const select = document.querySelector<HTMLSelectElement>(".add-quest-file-select")!;
    expect(select.options[0].textContent).toBe("(New file)");
    const fnGroup = document.querySelector<HTMLElement>(".add-quest-filename-group")!;
    expect(fnGroup.hidden).toBe(false);
    const nameInput = document.querySelector<HTMLInputElement>(".add-quest-name-input")!;
    const fnInput = document.querySelector<HTMLInputElement>(".add-quest-filename-input")!;

    // Duplicate name rejected without calling onSubmit
    nameInput.value = "Intro.101";
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    const createBtn = document.querySelector<HTMLButtonElement>(".add-quest-dialog .modal-primary-btn")!;
    createBtn.click();
    expect(calls).toEqual([]);
    expect(document.querySelector(".add-quest-error")!.textContent).toContain("already exists");

    // Valid name -> updates suggested filename until user edits filename manually
    nameInput.value = "Intro.999";
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(fnInput.value.endsWith("_999.lua") || fnInput.value.includes("999")).toBe(true);

    // Switch to existing file -> filename group hidden; error kept in modal; then succeed
    select.value = sourceFiles[1].path;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    expect(fnGroup.hidden).toBe(true);
    nameInput.value = "Intro.999";
    createBtn.click();
    expect(calls).toEqual(["Intro.999"]);
    expect(document.querySelector(".modal-backdrop")).not.toBeNull();
    expect(document.querySelector(".add-quest-error")!.textContent).toBe("Simulated failure");

    failNext = false;
    createBtn.click();
    expect(document.querySelector(".modal-backdrop")).toBeNull();

    // Escape closes without submitting
    showAddQuestModal({
      existingQuestIds: [],
      sourceFiles,
      selectedQuestId: null,
      defaultTargetPath: null,
      defaultDirRel: "10_Intro",
      onSubmit: () => {
        calls.push("escape-should-not");
        return null;
      },
    });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.querySelector(".modal-backdrop")).toBeNull();
    expect(calls).toEqual(["Intro.999", "Intro.999"]);
  });

  it("canvas toolbar has Add quest button with icon and text", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    let clicked = 0;
    new QuestCanvasView(host, {
      onOpenFolder() {}, onReload() {}, onSave() {}, onSelectQuest() {},
      onAddQuest() { clicked++; },
    });
    const btn = host.querySelector<HTMLButtonElement>("#add-quest-btn")!;
    expect(btn).not.toBeNull();
    expect(btn.textContent).toContain("Add quest");
    expect(btn.querySelector("svg")).not.toBeNull();
    btn.click();
    expect(clicked).toBe(1);
  });
});
