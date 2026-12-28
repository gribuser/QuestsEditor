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
import type { QuestDefinition } from "../lua/types";

beforeAll(() => {
  (HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
  (HTMLElement.prototype as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {};
});

function loadReal() {
  const projectRoot = resolve(process.cwd(), "..");
  const dir = join(projectRoot, "Content/Lua/200_GameProgress/10_Intro");
  const paths = [
    join(projectRoot, "Content/Lua/190_GameProgress.lua"),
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
    expect(container.querySelectorAll(".quest-card").length).toBe(quests.length);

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
