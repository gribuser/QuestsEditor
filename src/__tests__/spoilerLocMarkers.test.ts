// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { decodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { parseNarrativeCsv } from "../data/csv";
import { parsePoFile } from "../po/poFile";
import { DraftSession } from "../model/draftStore";
import { DetailsPanelView } from "../ui/DetailsPanel";
import type { LoadedFile } from "../lua/types";

beforeAll(() => {
  (HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
  (HTMLElement.prototype as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {};
});

describe("closed spoiler badges and red token inputs on missing localization", () => {
  it("marks closed stage/Stages spoilers with language badges and turns only offending token inputs red", () => {
    const projectRoot = resolve(process.cwd(), "..");
    const p = join(projectRoot, "Content/Lua/200_GameProgress/10_Intro/101_Movement.lua");
    const file: LoadedFile = {
      ...decodeLuaFile("Content/Lua/200_GameProgress/10_Intro/101_Movement.lua", new Uint8Array(readFileSync(p))),
      absPath: p.split("\\").join("/"),
      hash: "h1",
    };
    const quests = extractQuestsFromLua(file);
    const q = quests[0];
    const csvTexts = parseNarrativeCsv(
      decodeLuaFile("csv", new Uint8Array(readFileSync(join(projectRoot, "Content/Localization/NarrativeDialogs.csv")))).text,
    );
    const poPath = join(projectRoot, "Content/Localization/Primitive/ru-RU/Primitive.po");
    const poFile: LoadedFile = {
      ...decodeLuaFile("Localization/Primitive/ru-RU/Primitive.po", new Uint8Array(readFileSync(poPath))),
      absPath: poPath.split("\\").join("/"),
      hash: "po1",
    };
    const po = { lang: "ru-RU", label: "RU", file: poFile, parsed: parsePoFile(poFile.text) };
    const session = new DraftSession(csvTexts, new Map([["ru-RU", po]]));

    const sd = session.getStageDrafts(q)[0];
    // Ensure stage 0 hint has EN text but NO RU translation, and first replica has full EN+RU
    const hintTok = sd.hintTokenText.trim();
    const rep = sd.dialogue.find((x) => x.present)!;
    session.setTextForLang("en", hintTok, "Hint EN ok");
    session.setTextForLang("ru-RU", hintTok, "");
    session.setTextForLang("en", rep.tokenText.trim(), "Rep EN ok");
    session.setTextForLang("ru-RU", rep.tokenText.trim(), "Rep RU ok");
    const titleTok = session.getTitleTokenDraft(q).trim();
    session.setTextForLang("en", titleTok, "Title EN ok");
    session.setTextForLang("ru-RU", titleTok, "Title RU ok");

    const host = document.createElement("div");
    document.body.appendChild(host);
    const details = new DetailsPanelView(host, () => session, () => {}, () => quests);
    details.render(q);

    const titleInput = host.querySelector<HTMLInputElement>(".token-input")!;
    expect(titleInput.value).toBe(titleTok);
    expect(titleInput.classList.contains("missing-loc")).toBe(false);

    // Stage 0 open -> its token inputs reflect missing RU on hint only
    const stage0Details = host.querySelector<HTMLDetailsElement>(".stage-details")!;
    stage0Details.open = true;
    const stage0HintInput = [...stage0Details.querySelectorAll<HTMLInputElement>(".token-input")].find(
      (i) => i.value === hintTok,
    )!;
    const stage0RepInput = [...stage0Details.querySelectorAll<HTMLInputElement>(".token-input")].find(
      (i) => i.value === rep.tokenText.trim(),
    )!;
    expect(stage0HintInput.classList.contains("missing-loc")).toBe(true);
    expect(stage0HintInput.title).toContain("RU");
    expect(stage0RepInput.classList.contains("missing-loc")).toBe(false);

    const hintRow = stage0HintInput.closest(".field-label-row")!;
    const langBtns = [...hintRow.querySelectorAll<HTMLButtonElement>(".lang-tab-btn")];
    const enBtn = langBtns.find((b) => b.dataset.lang === "en")!;
    const ruBtn = langBtns.find((b) => b.dataset.lang === "ru-RU")!;
    expect(enBtn.classList.contains("missing-loc")).toBe(false);
    expect(ruBtn.classList.contains("missing-loc")).toBe(true);

    const repRow = stage0RepInput.closest(".field-label-row")!;
    for (const b of repRow.querySelectorAll(".lang-tab-btn")) {
      expect(b.classList.contains("missing-loc")).toBe(false);
    }

    // Closed spoiler summary badges exist in DOM for stage 0 (hidden by CSS when open, shown when closed)
    const stage0Box = stage0Details.querySelector<HTMLElement>("summary .spoiler-loc-missing")!;
    expect([...stage0Box.querySelectorAll(".loc-missing-badge")].map((b) => b.textContent)).toEqual(["RU"]);

    const stagesDetails = host.querySelector<HTMLDetailsElement>("#spoiler-stages")!;
    const stagesBox = stagesDetails.querySelector<HTMLElement>(".outer-summary .spoiler-loc-missing")!;
    expect([...stagesBox.querySelectorAll(".loc-missing-badge")].map((b) => b.textContent)).toEqual(["RU"]);

    // CSS rules hide badges when [open]
    const css = readFileSync(join(process.cwd(), "src/styles.css"), "utf8");
    expect(css).toMatch(/\.stage-details\[open\] > summary\.stage-summary \.spoiler-loc-missing/);
    expect(css).toMatch(/\.details-spoiler\[open\] > \.outer-summary \.spoiler-loc-missing/);
    expect(css).toMatch(/\.lang-tab-btn\.active\.missing-loc/);

    // Fill RU for hint -> red and spoiler badges clear immediately
    session.setTextForLang("ru-RU", hintTok, "Подсказка RU");
    details.render(q);
    const stage0Again = host.querySelector<HTMLDetailsElement>(".stage-details")!;
    const hintInputAgain = [...stage0Again.querySelectorAll<HTMLInputElement>(".token-input")].find(
      (i) => i.value === hintTok,
    )!;
    expect(hintInputAgain.classList.contains("missing-loc")).toBe(false);
    for (const b of hintInputAgain.closest(".field-label-row")!.querySelectorAll(".lang-tab-btn")) {
      expect(b.classList.contains("missing-loc")).toBe(false);
    }
    const boxAgain = stage0Again.querySelector("summary .spoiler-loc-missing")!;
    expect(boxAgain.querySelectorAll(".loc-missing-badge").length).toBe(0);

    // Clearing EN makes EN badge/marker appear (empty EN counts as missing)
    session.setTextForLang("en", hintTok, "");
    details.render(q);
    const stage0Third = host.querySelector<HTMLDetailsElement>(".stage-details")!;
    const enBox = stage0Third.querySelector("summary .spoiler-loc-missing")!;
    expect([...enBox.querySelectorAll(".loc-missing-badge")].map((b) => b.textContent)).toContain("EN");
  });
});
