// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { decodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { parseNarrativeCsv } from "../data/csv";
import { buildQuestGraph } from "../model/questGraph";
import { TRIGGER_STYLES, triggerStyleFor } from "../model/triggerStyles";
import { computeCardTabLayout, QuestCanvasView, TAB_BOTTOM_OFFSET, TAB_HEIGHT, TAB_LEFT, TAB_RIGHT, TAB_TOP_OFFSET, TAB_VGAP } from "../canvas/QuestCanvas";
import type { QuestDefinition, QuestTriggerInfo } from "../lua/types";

beforeAll(() => {
  (HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
  (HTMLElement.prototype as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {};
});

function loadQuests() {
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

describe("trigger styles map", () => {
  it("maps all specified events to expected letters and clean distinct colors", () => {
    expect(triggerStyleFor("DirectTrigger").letter).toBe("D");
    expect(triggerStyleFor("LootExchange").letter).toBe("E");
    expect(triggerStyleFor("LocationReached").letter).toBe("L");
    expect(triggerStyleFor("GameProgress").letter).toBe("G");
    expect(triggerStyleFor("Timer").letter).toBe("T");
    expect(triggerStyleFor("Interaction").letter).toBe("I");
    expect(triggerStyleFor("UI_ElementClick").letter).toBe("U");
    for (const c of ["ConstructionProgressBlueprint", "ConstructionProgressPlaced", "ConstructionProgressFinished"]) {
      expect(triggerStyleFor(c).letter).toBe("C");
      expect(triggerStyleFor(c).color).toBe(TRIGGER_STYLES.ConstructionProgressPlaced.color);
    }
    const colors = ["DirectTrigger", "LootExchange", "LocationReached", "GameProgress", "Timer", "Interaction", "UI_ElementClick", "ConstructionProgressPlaced", "ConstructionFinished"].map(
      (k) => triggerStyleFor(k).color,
    );
    expect(new Set(colors).size).toBe(colors.length); // all distinct colors (including U)
  });
});

describe("parser trigger extraction for StartedOn and ProgressOn", () => {
  it("extracts trigger lists in table order with event names", () => {
    const { quests, csv } = loadQuests();
    const q101 = quests.find((q) => q.id === "Intro.101")!;
    expect(q101.startedOnTriggers.map((t) => t.eventName)).toEqual(["GameProgress"]);
    expect(q101.progressOnTriggers.map((t) => t.eventName)).toEqual(["LocationReached"]);
    expect(q101.startedOnTriggers[0].eventKeySource).toBe("P2PDOM.GameProgressEvents.GameProgress");

    // Bootstrap is not parsed from quest files; graph fakes hardcoded root node with no trigger tabs
    expect(quests.find((q) => q.id === "Bootstrap")).toBeUndefined();
    const graph = buildQuestGraph(quests, csv);
    const rootNode = graph.nodes.find((n) => n.id === "Bootstrap")!;
    expect(rootNode.isRoot).toBe(true);
    expect(rootNode.name).toBe("Bootstrap");
    expect(rootNode.progressTriggers).toEqual([]);
    expect(rootNode.startedTriggers).toEqual([]);
  });
});

describe("card trigger tabs layout, G-tab edge endpoints and tab click", () => {
  it("places StartedOn tabs top-left and ProgressOn tabs anchored right-bottom", () => {
    const mk = (section: "StartedOn" | "ProgressOn", eventName: string, i: number) => ({
      section, eventName, eventKeySource: eventName,
      entrySpan: { start: i, end: i + 1 }, keySpan: { start: i, end: i + 1 }, valueSpan: { start: i, end: i + 1 }, valueExpr: { type: "TableConstructorExpression", fields: [] } as unknown as QuestTriggerInfo["valueExpr"],
    });
    const mockNode = {
      id: "X", name: "X", title: "T", titleToken: null, sourcePath: "",
      startedOn: [], replicas: [], startedTriggers: [mk("StartedOn", "GameProgress", 0), mk("StartedOn", "LootExchange", 1)],
      progressTriggers: [mk("ProgressOn", "LocationReached", 2), mk("ProgressOn", "Interaction", 3)],
    };
    const { height, items } = computeCardTabLayout(mockNode);
    expect(items).toHaveLength(4);
    const sItems = items.filter((p) => p.info.section === "StartedOn");
    const pItems = items.filter((p) => p.info.section === "ProgressOn");
    expect(sItems.every((p) => p.left === TAB_LEFT)).toBe(true);
    expect(pItems.every((p) => p.left === TAB_RIGHT)).toBe(true);
    expect(sItems[0].top).toBe(TAB_TOP_OFFSET);
    expect(sItems[1].top - sItems[0].top).toBe(TAB_HEIGHT + TAB_VGAP);
    // Last ProgressOn tab bottom anchored TAB_BOTTOM_OFFSET above card bottom
    const lastP = pItems[pItems.length - 1];
    expect(lastP.top + TAB_HEIGHT).toBe(height - TAB_BOTTOM_OFFSET);
  });

  it("renders color-coded tabs, connects edges to exact StartedOn G tab, and selects quest on tab click", () => {
    const { quests, csv } = loadQuests();
    const container = document.createElement("div");
    document.body.appendChild(container);
    let selectedViaCallback: string | null = null;
    let clickedTab: { questId: string; section: string; eventName: string } | null = null;

    const canvas = new QuestCanvasView(container, {
      onOpenFolder() {},
      onReload() {},
      onSave() {},
      onSelectQuest(id) { selectedViaCallback = id; },
      onTriggerTabClick(args) { clickedTab = args; },
    });

    canvas.setGraph(buildQuestGraph(quests, csv));
    canvas.deselect();

    const card101 = container.querySelector<HTMLElement>('.quest-card[data-quest-id="Intro.101"]')!;
    const tabs = [...card101.querySelectorAll<HTMLElement>(".trigger-tab")];
    // Intro.101 has StartedOn: GameProgress and ProgressOn: LocationReached
    const startedTabs = tabs.filter((t) => t.dataset.section === "StartedOn");
    const progressTabs = tabs.filter((t) => t.dataset.section === "ProgressOn");
    expect(startedTabs.length).toBeGreaterThanOrEqual(1);
    expect(progressTabs.length).toBeGreaterThanOrEqual(1);

    const gpTab = startedTabs.find((t) => t.dataset.event === "GameProgress")!;
    expect(gpTab.textContent).toBe("G");
    const hex = TRIGGER_STYLES.GameProgress.color;
    const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
    expect(gpTab.style.backgroundColor).toBe(`rgb(${r}, ${g}, ${b})`);
    expect(parseInt(gpTab.style.top, 10)).toBe(TAB_TOP_OFFSET);

    // Edge entering Intro.101 ends at exact StartedOn G tab anchor (tx = box.x + TAB_LEFT)
    const edgeGroup = container.querySelector<SVGGElement>("#edges-group")!;
    const paths = [...edgeGroup.querySelectorAll("path")].map((p) => p.getAttribute("d") || "");
    const endPoint = (d: string) => {
      const parts = d.split(",");
      const last = parts[parts.length - 1].trim(); // "<tx> <ty>" with trailing )? d ends ", tx ty"
      const nums = last.split(/\s+/).map(Number);
      return { x: nums[0], y: nums[1] };
    };
    const cardLeft = parseFloat(card101.style.left);
    const gpCenterY = parseFloat(card101.style.top) + parseFloat(gpTab.style.top) + TAB_HEIGHT / 2;
    const foundEdgeToTab = paths.some((d) => {
      const ep = endPoint(d);
      return Math.abs(ep.x - (cardLeft + TAB_LEFT)) < 0.01 && Math.abs(ep.y - gpCenterY) < 0.01;
    });
    expect(foundEdgeToTab, `at least one edge must terminate on Intro.101 StartedOn G tab left anchor`).toBe(true);

    // Click GP tab -> selects quest, notifies callbacks, does not require card body click
    gpTab.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(canvas.getSelectedId()).toBe("Intro.101");
    expect(selectedViaCallback).toBe("Intro.101");
    expect(clickedTab).toEqual({ questId: "Intro.101", section: "StartedOn", eventName: "GameProgress" });
  });
});
