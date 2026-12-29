// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { decodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { parseNarrativeCsv } from "../data/csv";
import { buildQuestGraph } from "../model/questGraph";
import { DraftSession } from "../model/draftStore";
import { QuestCanvasView } from "../canvas/QuestCanvas";
import { DetailsPanelView } from "../ui/DetailsPanel";
import type { LoadedFile, QuestDefinition } from "../lua/types";
import { parsePoFile, type PoLanguageSource } from "../po/poFile";

beforeAll(() => {
  (HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
  (HTMLElement.prototype as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {};
});

function loadReal() {
  const projectRoot = resolve(process.cwd(), "..");
  const dir = join(projectRoot, "Content/Lua/200_GameProgress/10_Intro");
  const paths = [
    ...readdirSync(dir).filter((n) => n.endsWith(".lua")).map((n) => join(dir, n)),
  ];
  const quests: QuestDefinition[] = [];
  for (const p of paths) {
    const d = decodeLuaFile(relative(projectRoot, p).split("\\").join("/"), new Uint8Array(readFileSync(p)));
    quests.push(...extractQuestsFromLua(d));
  }
  const csv = parseNarrativeCsv(readFileSync(join(projectRoot, "Content/Localization/NarrativeDialogs.csv"), "utf-8"));
  return { quests, csv };
}

describe("UI integration render smoke test", () => {
  it("renders canvas, selects every quest in details panel, and exercises add/remove buttons without throwing", () => {
    const { quests, csv } = loadReal();
    const container = document.createElement("div");
    document.body.appendChild(container);

    const session = new DraftSession(csv);
    const details = new DetailsPanelView(
      document.createElement("div"),
      () => session,
      () => {},
      () => quests,
    );

    const canvas = new QuestCanvasView(container, {
      onOpenFolder() {},
      onReload() {},
      onSave() {},
      onSelectQuest(id) {
        details.render(quests.find((q) => q.id === id) ?? null);
      },
      onDetailsWidthChange() {},
    });
    canvas.setDetailsPanelWidth(615);

    const boundDetails = new DetailsPanelView(
      canvas.getDetailsElement(),
      () => session,
      () => {},
      () => quests,
    );
    void details;

    canvas.setGraph(buildQuestGraph(quests, csv));
    expect(container.querySelectorAll(".quest-card").length).toBe(quests.length + 1);
    expect(container.querySelector('.quest-card[data-quest-id="Bootstrap"]')?.classList.contains("root-card")).toBe(true);
    canvas.selectQuest("Bootstrap");
    expect(canvas.getSelectedId()).toBeNull();

    for (const q of quests) {
      expect(() => boundDetails.render(q), `render details for ${q.id}`).not.toThrow();
      const panelHtml = canvas.getDetailsElement().innerHTML;
      expect(panelHtml.length, `non-empty details html for ${q.id}`).toBeGreaterThan(20);

      if (!q.hasPlayerQuest) continue;

      const addHintBtn = canvas.getDetailsElement().querySelector<HTMLButtonElement>(".hint-add-btn");
      if (addHintBtn) {
        addHintBtn.click();
        expect(canvas.getDetailsElement().innerHTML.length).toBeGreaterThan(20);
      }
      const removeHintBtn = canvas.getDetailsElement().querySelector<HTMLButtonElement>(".hint-remove-btn");
      if (removeHintBtn) {
        removeHintBtn.click();
      }

      const addStageBtn = Array.from(canvas.getDetailsElement().querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent === "Add stage",
      );
      if (addStageBtn) {
        addStageBtn.click();
        expect(canvas.getDetailsElement().innerHTML).toContain("Add stage");
      }

      const addReplicaBtn = Array.from(canvas.getDetailsElement().querySelectorAll<HTMLButtonElement>("button")).find(
        (b) => b.textContent === "Add replica",
      );
      if (addReplicaBtn) {
        addReplicaBtn.click();
      }

      const removeStageBtn = canvas.getDetailsElement().querySelector<HTMLButtonElement>(".stage-remove-btn");
      if (removeStageBtn) {
        removeStageBtn.click();
        const cancelBtn = Array.from(document.querySelectorAll<HTMLButtonElement>(".modal-dialog button")).find(
          (b) => b.textContent === "Cancel",
        );
        expect(cancelBtn, "modal must appear on stage x").toBeDefined();
        cancelBtn!.click();
        expect(document.querySelector(".modal-backdrop")).toBeNull();
      }
    }

    const splitter = container.querySelector<HTMLElement>("#details-splitter")!;
    splitter.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 600 }));
    splitter.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0, clientX: 550 }));
  });
});

describe("isStringEditingTarget routing for Ctrl+Z / Ctrl+Y", () => {
  it("returns true for string fields (input/textarea) and false for buttons/cards/summary/body", async () => {
    const { isStringEditingTarget } = await import("../ui/focusUtils");
    const textInput = document.createElement("input");
    textInput.type = "text";
    const ta = document.createElement("textarea");
    const btn = document.createElement("button");
    const card = document.createElement("div");

    document.body.append(textInput, ta, btn, card);
    expect(isStringEditingTarget(textInput)).toBe(true);
    expect(isStringEditingTarget(ta)).toBe(true);
    expect(isStringEditingTarget(btn)).toBe(false);
    expect(isStringEditingTarget(card)).toBe(false);

    // When focus is on body (clicked card), body check consults activeElement
    btn.focus();
    expect(isStringEditingTarget(document.body)).toBe(false);
    ta.focus();
    expect(isStringEditingTarget(document.body)).toBe(true);
    ta.remove();
    textInput.remove();
    btn.remove();
    card.remove();
  });
});

describe("Localization language tabs on text fields", () => {
  it("shows EN and RU tabs on Title, Hint and Replica fields, switches text and edits only msgstr on RU tab", () => {
    const projectRoot = resolve(process.cwd(), "..");
    const poRaw = new Uint8Array(readFileSync(join(projectRoot, "Content/Localization/Primitive/ru-RU/Primitive.po")));
    const poFile: LoadedFile = {
      ...decodeLuaFile("Localization/Primitive/ru-RU/Primitive.po", poRaw),
      absPath: "C:/Work/Primitive/Content/Localization/Primitive/ru-RU/Primitive.po",
      hash: "po-h0",
    };
    const poSrc: PoLanguageSource = { lang: "ru-RU", label: "RU", file: poFile, parsed: parsePoFile(poFile.text) };

    const { quests, csv } = loadReal();
    const newPanel = document.createElement("div");
    document.body.appendChild(newPanel);
    const session = new DraftSession(csv, new Map([["ru-RU", poSrc]]));
    const details = new DetailsPanelView(newPanel, () => session, () => {}, () => quests);
    const q120 = quests.find((q) => q.id === "Intro.120")!;
    details.render(q120);

    const tabGroups = newPanel.querySelectorAll(".lang-tabs");
    expect(tabGroups.length).toBeGreaterThanOrEqual(3);

    const firstTabs = [...tabGroups[0].querySelectorAll<HTMLButtonElement>(".lang-tab-btn")];
    expect(firstTabs.map((b) => b.textContent)).toEqual(["EN", "RU"]);

    const hintLabel = [...newPanel.querySelectorAll<HTMLElement>("label.field-label")].find((l) => l.textContent === "Hint")!;
    const hintRow = hintLabel.parentElement!;
    const hintTabs = [...hintRow.querySelectorAll<HTMLButtonElement>(".lang-tab-btn")];
    const hintTa = hintRow.parentElement!.querySelector<HTMLElement>(".details-textarea") as unknown as HTMLElement & { value: string; placeholder: string };
    const hintToken = q120.stages[0].hint!.token!;
    const ruExpected = poSrc.parsed.entries.get(hintToken)?.msgstr ?? "";

    expect(hintTabs[0].classList.contains("active")).toBe(true);
    hintTabs[1].click();
    expect(hintTa.dataset.lang).toBe("ru-RU");
    expect(hintTa.value).toBe(ruExpected);
    if (ruExpected === "") { expect(hintTa.placeholder.length).toBeGreaterThan(0); }

    hintTa.value = "Редактированная русская подсказка";
    hintTa.dispatchEvent(new Event("input", { bubbles: true }));
    expect(session.getPoText("ru-RU", hintToken)).toBe("Редактированная русская подсказка");
    expect(session.getCsvText(hintToken)).toContain("Select");
    expect(session.isQuestDirty(q120)).toBe(true);

    hintTabs[0].click();
    expect(hintTa.value).toBe(session.getCsvText(hintToken));
    expect(hintTa.value).not.toContain("Редактированная");
  });
});
