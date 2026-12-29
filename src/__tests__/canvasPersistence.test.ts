// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { canvasFolderKey, loadSettings, saveSettings, type CanvasSavedView } from "../settings";
import { QuestCanvasView } from "../canvas/QuestCanvas";
import type { QuestGraphModel } from "../model/questGraph";

beforeAll(() => {
  (HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
  (HTMLElement.prototype as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {};
});

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

function sampleGraph(ids = ["Q.A", "Q.B", "Q.C"]): QuestGraphModel {
  return {
    nodes: ids.map((id, i) => ({
      id,
      name: id,
      title: "Title " + id,
      titleToken: id + "_Title",
      sourcePath: "test.lua",
      startedOn: [],
      startedTriggers: [],
      progressTriggers: [],
      replicas: ["Replica " + i],
    })),
    edges: [],
    missingTargets: [],
  };
}

function makeCanvas(onViewChange?: (v: CanvasSavedView) => void) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const canvas = new QuestCanvasView(host, {
    onOpenFolder() {},
    onReload() {},
    onSave() {},
    onSelectQuest() {},
    onViewChange,
  });
  return { host, canvas };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("canvas position and viewport persistence", () => {
  it("persists and sanitizes canvasViews per folder key in settings", () => {
    const view: CanvasSavedView = {
      positions: { "Q.A": { x: 120.5, y: -40 }, "Q.B": { x: 500, y: 300 } },
      panX: -222,
      panY: 135,
      zoom: 1.35,
      selectedId: "Q.B",
    };
    saveSettings({ detailsPanelWidth: 700, canvasViews: { [canvasFolderKey("C:/Work/Primitive/Content")]: view } });
    const loaded = loadSettings();
    expect(loaded.detailsPanelWidth).toBe(700);
    const key = canvasFolderKey("C:\\Work\\Primitive\\Content\\");
    expect(key).toBe("c:\\work\\primitive\\content");
    expect(loaded.canvasViews[key]).toEqual(view);

    localStorage.setItem(
      "questseditor.settings",
      JSON.stringify({
        canvasViews: {
          good: view,
          badZoom: { ...view, zoom: 0 },
          badNumbers: { ...view, panX: "oops" },
        },
      }),
    );
    const cleaned = loadSettings();
    expect(Object.keys(cleaned.canvasViews)).toEqual(["good"]);
  });

  it("restores saved card positions, pan/zoom, and selection without overriding with fit-to-view", async () => {
    const savedView: CanvasSavedView = {
      positions: { "Q.A": { x: 777, y: 333 }, "Q.B": { x: -250, y: 910 } },
      panX: -410,
      panY: 275,
      zoom: 1.45,
      selectedId: "Q.B",
    };
    const { host, canvas } = makeCanvas();
    const graph = sampleGraph(["Q.A", "Q.B", "Q.C"]);
    canvas.setGraph(graph, { savedView });

    const cardA = host.querySelector<HTMLElement>('.quest-card[data-quest-id="Q.A"]')!;
    const cardB = host.querySelector<HTMLElement>('.quest-card[data-quest-id="Q.B"]')!;
    const cardC = host.querySelector<HTMLElement>('.quest-card[data-quest-id="Q.C"]')!;
    expect(parseFloat(cardA.style.left)).toBe(777);
    expect(parseFloat(cardA.style.top)).toBe(333);
    expect(parseFloat(cardB.style.left)).toBe(-250);
    expect(parseFloat(cardB.style.top)).toBe(910);
    expect(cardB.classList.contains("selected")).toBe(true);
    expect(cardA.classList.contains("selected")).toBe(false);
    expect(Number.isFinite(parseFloat(cardC.style.left))).toBe(true);

    const world = host.querySelector<HTMLElement>("#canvas-world") || (host.querySelector(".canvas-world") as HTMLElement);
    const expectedTransform = `translate(-410px, 275px) scale(1.45)`;
    expect(world.style.transform).toBe(expectedTransform);

    await sleep(50);
    expect(world.style.transform).toBe(expectedTransform);
    expect(parseFloat(cardA.style.left)).toBe(777);
  });

  it("saves positions after card drag and viewport pan/zoom via debounce and flush", async () => {
    const saved: CanvasSavedView[] = [];
    const { host, canvas } = makeCanvas((v) => saved.push(v));
    canvas.setGraph(sampleGraph());
    await sleep(60);

    vi.useFakeTimers();
    const cardA = host.querySelector<HTMLElement>('.quest-card[data-quest-id="Q.A"]')!;
    const startLeft = parseFloat(cardA.style.left);
    const startTop = parseFloat(cardA.style.top);
    const zoom = canvas.getSavedView().zoom;

    cardA.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 100, clientY: 100, pointerId: 1 } as MouseEventInit));
    cardA.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 160, clientY: 140 }));
    cardA.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 160, clientY: 140 }));

    expect(parseFloat(cardA.style.left)).toBeCloseTo(startLeft + 60 / zoom);
    expect(parseFloat(cardA.style.top)).toBeCloseTo(startTop + 40 / zoom);

    vi.advanceTimersByTime(250);
    expect(saved.length).toBeGreaterThan(0);
    const latest = saved[saved.length - 1];
    expect(latest.positions["Q.A"].x).toBeCloseTo(startLeft + 60 / zoom);
    expect(latest.positions["Q.A"].y).toBeCloseTo(startTop + 40 / zoom);
    expect(latest.zoom).toBeCloseTo(zoom);
    expect(Number.isFinite(latest.panX)).toBe(true);
    expect(Number.isFinite(latest.panY)).toBe(true);
  });
});
