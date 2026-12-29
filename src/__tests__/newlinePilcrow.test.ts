// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createNewlineEditor } from "../ui/newlineEditor";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { decodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { parseNarrativeCsv } from "../data/csv";
import { DraftSession } from "../model/draftStore";
import { DetailsPanelView } from "../ui/DetailsPanel";
import type { LoadedFile } from "../lua/types";

describe("newline editor pilcrow marks", () => {
  it("renders non-editable pilcrow per real newline, excludes pilcrow from value, keeps one pilcrow per \\n", () => {
    const ed = createNewlineEditor(3);
    document.body.appendChild(ed);
    ed.value = "line one\nwrapped line text here\nlast line";
    const pils = ed.querySelectorAll(".nl-pilcrow");
    expect(pils.length).toBe(2);
    for (const p of pils) {
      expect(p.getAttribute("contenteditable")).toBe("false");
      expect(p.textContent).toBe("¶");
    }
    expect(ed.value).toBe("line one\nwrapped line text here\nlast line");
    expect(ed.value.includes("¶")).toBe(false);
    expect(ed.textContent).toContain("¶");
    expect(ed.querySelectorAll("br").length).toBe(2);
  });

  it("updates value on input before external listeners run and self-heals DOM structure", () => {
    const ed = createNewlineEditor(3);
    document.body.appendChild(ed);
    ed.value = "abc\ndef";
    let seenByExternal = "";
    ed.addEventListener("input", () => {
      seenByExternal = ed.value;
    });

    // Simulate browser deleting 'b' from text node then firing native input
    const textNode = ed.childNodes[0] as Text;
    textNode.nodeValue = "ac";
    ed.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    expect(ed.value).toBe("ac\ndef");
    expect(seenByExternal).toBe("ac\ndef");
    expect(ed.querySelectorAll(".nl-pilcrow").length).toBe(1);
  });

  it("DetailsPanel renders pilcrow marks for CSV literal \\n and saves edits as literal \\n in CSV", () => {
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
    const session = new DraftSession(parseNarrativeCsv(csvFile.text), new Map());
    const host = document.createElement("div");
    document.body.appendChild(host);
    const details = new DetailsPanelView(host, () => session, () => {}, () => quests);
    details.render(quests[0]);

    const hintEditor = [...host.querySelectorAll<HTMLElement & { value: string }>(".nl-editor")].find((e) =>
      e.value.includes("Reach the hilltop"),
    )!;
    const hintTok = quests[0].stages[0].hint!.token!;
    const nlCount = (session.getTextForLang("en", hintTok).match(/\n/g) ?? []).length;
    expect(nlCount).toBeGreaterThan(0);
    expect(hintEditor.querySelectorAll(".nl-pilcrow").length).toBe(nlCount);
    expect(hintEditor.value.includes("¶")).toBe(false);

    hintEditor.value = hintEditor.value + "\nNew line typed";
    hintEditor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertLineBreak" }));
    expect(hintEditor.querySelectorAll(".nl-pilcrow").length).toBe(nlCount + 1);

    const plan = session.buildSavePlan(quests, [luaFile], csvFile);
    expect(plan.errors).toEqual([]);
    const csvText = decodeLuaFile("csv", new Uint8Array(plan.writes.find((w) => w.path === csvFile.absPath)!.newBytes)).text;
    const row = csvText.split(/\r\n|\n/).find((l) => l.startsWith(hintTok + ","))!;
    expect(row).toContain("\\nNew line typed");
    expect(row.includes("\\\\n")).toBe(false);
  });
});
