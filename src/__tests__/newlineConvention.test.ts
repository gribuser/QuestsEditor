// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { decodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { parseNarrativeCsv } from "../data/csv";
import { normalizeEditorText, toFileNewlines } from "../data/textNewlines";
import { parsePoFile } from "../po/poFile";
import { DraftSession } from "../model/draftStore";
import { DetailsPanelView } from "../ui/DetailsPanel";
import type { LoadedFile } from "../lua/types";

beforeAll(() => {
  (HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
  (HTMLElement.prototype as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {};
});

function loadEnv() {
  const projectRoot = resolve(process.cwd(), "..");
  const p = join(projectRoot, "Content/Lua/200_GameProgress/10_Intro/101_Movement.lua");
  const luaFile: LoadedFile = {
    ...decodeLuaFile("Content/Lua/200_GameProgress/10_Intro/101_Movement.lua", new Uint8Array(readFileSync(p))),
    absPath: p.split("\\").join("/"),
    hash: "l1",
  };
  const quests = extractQuestsFromLua(luaFile);
  const csvPath = join(projectRoot, "Content/Localization/NarrativeDialogs.csv");
  const csvFile: LoadedFile = {
    ...decodeLuaFile("Localization/NarrativeDialogs.csv", new Uint8Array(readFileSync(csvPath))),
    absPath: csvPath.split("\\").join("/"),
    hash: "c1",
  };
  const csvRaw = csvFile.text;
  const poPath = join(projectRoot, "Content/Localization/Primitive/ru-RU/Primitive.po");
  const poFile: LoadedFile = {
    ...decodeLuaFile("Localization/Primitive/ru-RU/Primitive.po", new Uint8Array(readFileSync(poPath))),
    absPath: poPath.split("\\").join("/"),
    hash: "po1",
  };
  const po = { lang: "ru-RU", label: "RU", file: poFile, parsed: parsePoFile(poFile.text) };
  return { luaFile, quests, csvFile, csvRaw, poFile, po, makeSession: () => new DraftSession(parseNarrativeCsv(csvRaw), new Map([["ru-RU", po]])) };
}

describe("newline convention: real newlines in editor, literal \\n in .csv and .po", () => {
  it("helper conversions are idempotent and never double backslashes", () => {
    const editor = normalizeEditorText("line A\\nline B\r\nline C");
    expect(editor).toBe("line A\nline B\nline C");
    expect(normalizeEditorText(editor)).toBe(editor);

    const fileText = toFileNewlines("line A\nline B");
    expect(fileText).toBe("line A\\nline B");
    expect(fileText.includes("\\n")).toBe(true);
    expect(fileText.includes("\\\\n")).toBe(false);
    expect(toFileNewlines(fileText)).toBe(fileText);
  });

  it("shows literal CSV \\n as real textarea newlines and writes real newlines back as single literal \\n in CSV", () => {
    const { luaFile, quests, csvFile, csvRaw, makeSession } = loadEnv();
    const session = makeSession();
    const hintTok = quests[0].stages[0].hint!.token!;
    const csvOrigVal = parseNarrativeCsv(csvRaw).get(hintTok)!;
    expect(csvOrigVal.includes("\\n")).toBe(true); // CSV on disk stores literal backslash-n

    const editorVal = session.getTextForLang("en", hintTok);
    expect(editorVal.includes("\\n")).toBe(false); // no literal backslash-n in editor
    expect(editorVal).toContain("\n"); // real newline present

    const host = document.createElement("div");
    document.body.appendChild(host);
    const details = new DetailsPanelView(host, () => session, () => {}, () => quests);
    details.render(quests[0]);
    const hintTa = [...host.querySelectorAll<HTMLTextAreaElement>(".details-textarea")].find(
      (t) => t.value.includes("Reach the hilltop"),
    )!;
    expect(hintTa.value).toBe(editorVal);
    expect(hintTa.value.includes("\\n")).toBe(false);
    expect(hintTa.value).toContain("\n");

    // Simulate editing textarea adding a real newline (as pressing Enter does)
    hintTa.value = hintTa.value + "\nExtra line added";
    hintTa.dispatchEvent(new Event("input", { bubbles: true }));

    const plan = session.buildSavePlan(quests, [luaFile], csvFile);
    expect(plan.errors).toEqual([]);
    const w = plan.writes.find((x) => x.path === csvFile.absPath)!;
    const patchedCsv = decodeLuaFile("csv", new Uint8Array(w.newBytes)).text;
    // Physical line count unchanged (no raw newlines introduced into CSV lines!)
    expect(patchedCsv.split(/\r\n|\n/).length).toBe(csvRaw.split(/\r\n|\n/).length);
    const rowText = patchedCsv.split(/\r\n|\n/).find((l) => l.startsWith(hintTok + ","))!;
    expect(rowText).toContain("Extra line added");
    expect(rowText.includes("\\n")).toBe(true); // literal backslash-n present
    expect(rowText.includes("\\\\n")).toBe(false); // no double backslash-n
    // Re-reading CSV -> session normalizes back to real newline -> dirty false after markSaved
    const reMap = parseNarrativeCsv(patchedCsv);
    expect(reMap.get(hintTok)).toContain("\\nExtra line added");
  });

  it(".po writes single \\n on disk, never \\\\n, and reads \\r\\n/.po escapes as editor newlines without dirtying untouched entries", () => {
    const { luaFile, quests, csvFile, po, poFile, makeSession } = loadEnv();
    const session = makeSession();

    // Untouched session with normalized baselines -> no dirty, no writes
    expect(session.isQuestDirty(quests[0])).toBe(false);
    const emptyPlan = session.buildSavePlan(quests, [luaFile], csvFile);
    expect(emptyPlan.writes).toEqual([]);

    const token = "120_Hint";
    // Edit RU with real newline (as typed in textarea)
    session.setTextForLang("ru-RU", token, "Первая строка\nВторая строка");
    expect(session.getTextForLang("ru-RU", token)).toBe("Первая строка\nВторая строка");

    const plan = session.buildSavePlan(quests, [luaFile], csvFile);
    expect(plan.errors).toEqual([]);
    const poW = plan.writes.find((x) => x.path === poFile.absPath)!;
    expect(poW).toBeDefined();
    const patchedPo = decodeLuaFile("p.po", new Uint8Array(poW.newBytes)).text;
    expect(patchedPo).toContain('msgstr "Первая строка\\nВторая строка"');
    expect(patchedPo.includes("Первая строка\\\\nВторая строка")).toBe(false);

    const rePo = parsePoFile(patchedPo);
    expect(rePo.entries.get(token)!.msgstr).toBe("Первая строка\nВторая строка");

    // Also new .po block msgid with multiline EN writes single \n (never \\n)
    session.setTextForLang("ru-RU", token, "");
    session.setTextForLang("ru-RU", "999_NewLineTest", "RU line 1\nRU line 2");
    session.setCsvText("999_NewLineTest", "EN line 1\nEN line 2");
    const plan2 = session.buildSavePlan(quests, [luaFile], csvFile);
    const poW2 = plan2.writes.find((x) => x.path === poFile.absPath)!;
    const patchedPo2 = decodeLuaFile("p2.po", new Uint8Array(poW2.newBytes)).text;
    expect(patchedPo2).toContain('msgid "EN line 1\\nEN line 2"');
    expect(patchedPo2).toContain('msgstr "RU line 1\\nRU line 2"');
    expect(patchedPo2.includes("\\\\n")).toBe(false);
    void po;
  });
});
