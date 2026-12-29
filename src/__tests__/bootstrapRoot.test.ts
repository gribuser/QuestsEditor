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
import type { QuestDefinition } from "../lua/types";

beforeAll(() => {
  (HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
  (HTMLElement.prototype as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {};
});

describe("hardcoded Bootstrap root card", () => {
  it("fakes root node from 200_GameProgress-only quests and disables selection/drag on canvas", async () => {
    const projectRoot = resolve(process.cwd(), "..");
    const dir = join(projectRoot, "Content/Lua/200_GameProgress");
    const stack = [dir];
    const paths: string[] = [];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const e of readdirSync(cur, { withFileTypes: true })) {
        const full = join(cur, e.name);
        if (e.isDirectory()) stack.push(full);
        else if (e.name.endsWith(".lua")) paths.push(full);
      }
    }
    const quests: QuestDefinition[] = [];
    for (const p of paths) {
      quests.push(...extractQuestsFromLua(decodeLuaFile(relative(projectRoot, p), new Uint8Array(readFileSync(p)))));
    }
    expect(quests.every((q) => q.sourcePath.includes("200_GameProgress"))).toBe(true);
    expect(quests.find((q) => q.id === "Bootstrap")).toBeUndefined();
    expect(quests.find((q) => q.id === "TechProgress.Master")).toBeDefined();

    const csv = parseNarrativeCsv(readFileSync(join(projectRoot, "Content/Localization/NarrativeDialogs.csv"), "utf8"));
    const graph = buildQuestGraph(quests, csv);
    expect(graph.edges.some((e) => e.from === "Bootstrap" && e.to === "Intro.WELCOME")).toBe(true);
    expect(graph.edges.some((e) => e.from === "Bootstrap" && e.to === "TechProgress.Master")).toBe(true);
    expect(graph.missingTargets.some((m) => m.target === "Bootstrap")).toBe(false);

    const session = new DraftSession(csv, new Map(), { questNames: quests.map((q) => q.id) });
    expect(session.getTriggerValidationContext().questNames.has("Bootstrap")).toBe(true);

    const host = document.createElement("div");
    document.body.appendChild(host);
    const selectedCalls: Array<string | null> = [];
    const canvas = new QuestCanvasView(host, {
      onOpenFolder() {}, onReload() {}, onSave() {},
      onSelectQuest(id) { selectedCalls.push(id); },
    });
    canvas.setGraph(graph, { savedView: { positions: {}, panX: 0, panY: 0, zoom: 1, selectedId: "Bootstrap" } });
    await new Promise((r) => setTimeout(r, 30));

    expect(canvas.getSelectedId()).toBeNull();
    canvas.selectQuest("Bootstrap");
    expect(canvas.getSelectedId()).toBeNull();
    expect(selectedCalls).toEqual([]);

    const rootCard = host.querySelector<HTMLElement>('.quest-card[data-quest-id="Bootstrap"]')!;
    expect(rootCard.querySelectorAll(".trigger-tab").length).toBe(0);
    expect(rootCard.querySelector(".card-root-note")?.textContent).toBe("Hardcoded root");
    const leftBefore = rootCard.style.left;
    const topBefore = rootCard.style.top;

    rootCard.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 50, clientY: 50 }));
    rootCard.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 250, clientY: 200 }));
    rootCard.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 250, clientY: 200 }));

    expect(rootCard.style.left).toBe(leftBefore);
    expect(rootCard.style.top).toBe(topBefore);
    expect(canvas.getSelectedId()).toBeNull();
  });
});
