// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { decodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { parseNarrativeCsv } from "../data/csv";
import { parsePoFile } from "../po/poFile";
import { DraftSession } from "../model/draftStore";
import { collectQuestLocalizationTokens, missingLanguagesForTokens } from "../model/localizationGaps";
import { buildQuestGraph } from "../model/questGraph";
import { QuestCanvasView } from "../canvas/QuestCanvas";
import type { LoadedFile } from "../lua/types";

beforeAll(() => {
  (HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
  (HTMLElement.prototype as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {};
});

describe("missing localization badges on cards", () => {
  it("flags language when any token text is empty/whitespace or absent, including EN", () => {
    const texts: Record<string, Record<string, string>> = {
      en: { T1: "Hello", T2: "   ", T3: "World" },
      "ru-RU": { T1: "Привет", T2: "Пусто", T3: "" },
    };
    const getText = (lang: string, tok: string) => texts[lang]?.[tok] ?? "";
    const langs = [
      { id: "en", label: "EN" },
      { id: "ru-RU", label: "RU" },
    ];
    expect(missingLanguagesForTokens(["T1"], langs, getText)).toEqual([]);
    expect(missingLanguagesForTokens(["T1", "T2"], langs, getText)).toEqual(["EN"]);
    expect(missingLanguagesForTokens(["T3"], langs, getText)).toEqual(["RU"]);
    expect(missingLanguagesForTokens(["T1", "MISSING_TOKEN"], langs, getText)).toEqual(["EN", "RU"]);
    expect(missingLanguagesForTokens([], langs, getText)).toEqual([]);
  });

  it("collects title, non-removed stage hints and present replicas from drafts and renders badges on cards", () => {
    const projectRoot = resolve(process.cwd(), "..");
    const p = join(projectRoot, "Content/Lua/200_GameProgress/10_Intro/101_Movement.lua");
    const file: LoadedFile = {
      ...decodeLuaFile("Content/Lua/200_GameProgress/10_Intro/101_Movement.lua", new Uint8Array(readFileSync(p))),
      absPath: p.split("\\").join("/"),
      hash: "h1",
    };
    const quests = extractQuestsFromLua(file);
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
    const session = new DraftSession(csvTexts, new Map([["ru-RU", po]]), {
      questNames: quests.map((q) => q.id),
    });

    const computeAll = () => {
      const m = new Map<string, string[]>();
      for (const q of quests) {
        const labels = missingLanguagesForTokens(
          collectQuestLocalizationTokens(q, session),
          [{ id: "en", label: "EN" }, { id: "ru-RU", label: "RU" }],
          (lang, tok) => session.getTextForLang(lang, tok),
        );
        if (labels.length) m.set(q.id, labels);
      }
      return m;
    };

    const host = document.createElement("div");
    document.body.appendChild(host);
    const canvas = new QuestCanvasView(host, { onOpenFolder() {}, onReload() {}, onSave() {}, onSelectQuest() {} });
    canvas.setGraph(buildQuestGraph(quests, csvTexts));
    canvas.setMissingLocalizations(computeAll());

    const q = quests[0];
    const tokens = collectQuestLocalizationTokens(q, session);
    expect(tokens.length).toBeGreaterThan(0);
    const firstToken = tokens[0];

    // Fill RU for every token of quest 0 -> RU badge must disappear (as long as EN stays non-empty)
    for (const tok of tokens) {
      session.setTextForLang("ru-RU", tok, "Перевод: " + tok);
    }
    canvas.setMissingLocalizations(computeAll());
    const card = host.querySelector<HTMLElement>(`.quest-card[data-quest-id="${q.id}"]`)!;
    const badges = () => [...card.querySelectorAll<HTMLElement>(".loc-missing-badge")].map((b) => b.textContent);
    expect(badges()).not.toContain("RU");
    expect(badges()).not.toContain("EN");

    // Clear EN text (even to whitespace) -> EN badge appears
    session.setTextForLang("en", firstToken, "   ");
    canvas.setMissingLocalizations(computeAll());
    expect(badges()).toContain("EN");

    // Restore EN -> badges hidden again
    session.setTextForLang("en", firstToken, "English restored");
    canvas.setMissingLocalizations(computeAll());
    expect(badges()).toEqual([]);
    const box = card.querySelector<HTMLElement>(".card-loc-missing")!;
    expect(box.style.display).toBe("none");
  });
});
