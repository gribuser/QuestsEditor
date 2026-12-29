// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { decodeLuaFile } from "../lua/encoding";
import { buildProductionGraph, parseProductionItems } from "../production/parseProduction";
import { itemBorderColorForClass, PRODUCTION_COST_LINK_COLOR, PRODUCTION_OUTPUT_LINK_COLOR } from "../production/itemTypeStyles";
import { ProductionView } from "../production/ProductionView";
import type { LoadedFile } from "../lua/types";

vi.mock("../data/loadProduction", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { decodeLuaFile } = await import("../lua/encoding");
  return {
    loadProductionFilesFromTauri: async (folder: string) => {
      const luaDir = path.join(folder, "Lua");
      const files = fs
        .readdirSync(luaDir)
        .filter((n) => n.endsWith(".lua"))
        .map((n) => {
          const p = path.join(luaDir, n);
          return {
            ...decodeLuaFile("Lua/" + n, new Uint8Array(fs.readFileSync(p))),
            absPath: p.replace(/\\/g, "/"),
            hash: "h",
          };
        });
      return { folder, files };
    },
  };
});

beforeAll(() => {
  (HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
  (HTMLElement.prototype as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {};
});

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
});

function hexToRgbString(hex: string): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgb(${r}, ${g}, ${b})`;
}

function readTopLevelLuaFiles(): LoadedFile[] {
  const projectRoot = resolve(process.cwd(), "..");
  const luaDir = join(projectRoot, "Content/Lua");
  return readdirSync(luaDir)
    .filter((n) => n.endsWith(".lua"))
    .map((n) => {
      const p = join(luaDir, n);
      return {
        ...decodeLuaFile("Lua/" + n, new Uint8Array(readFileSync(p))),
        absPath: p.replace(/\\/g, "/"),
        hash: "h",
      };
    });
}

describe("ProducibleItemsTables AST parser and production graph", () => {
  it("extracts all items/groups with constructor class, ID, name and resolves STDCosts/Production/Produces links", () => {
    const { items, errors } = parseProductionItems(readTopLevelLuaFiles());
    expect(items.length).toBeGreaterThanOrEqual(260);
    expect(errors).toEqual([]);

    const byName = new Map(items.map((i) => [i.name, i]));
    const energy = byName.get("Energy")!;
    expect(energy.id).toBe(64);
    expect(energy.className).toBe("TBaseResource");

    const windmill = byName.get("Windmill")!;
    expect(windmill.id).toBe(8601);
    expect(windmill.className).toBe("TMachine");
    expect(windmill.recipes.some((r) => r.key === "Energy" && r.targetName === "Energy")).toBe(true);
    expect(windmill.costs.some((c) => c.key === "TimeToMake" && c.isTimeToMake)).toBe(true);
    // TimeToMake is time, not an item component — no TimeToMake STDCosts links drawn
    expect(windmill.costs.some((c) => c.key === "TimeToMake" && c.targetName !== null)).toBe(false);

    const wood = byName.get("Wood")!;
    expect(wood.costs.some((c) => c.key === "AnyEnergy" && c.targetName === "AnyEnergy")).toBe(true);

    expect(wood.requiresEnergy).toBe(true); // Wood requires AnyEnergy group -> Energy marker
    expect(items.filter((i) => i.requiresEnergy).length).toBeGreaterThanOrEqual(30);
    expect(items.filter((i) => i.requiresNanites).length).toBeGreaterThanOrEqual(30);

    const hiddenNames = ["Energy", "AnyEnergy", "Nanites", "EquipmentWear", "TimeToMake"];
    const graph = buildProductionGraph(items);
    expect(graph.nodes.length).toBe(items.length - hiddenNames.length);
    expect(graph.nodes.some((n) => hiddenNames.includes(n.name))).toBe(false);
    expect(
      graph.edges.some((e) => hiddenNames.includes(e.from) || hiddenNames.includes(e.to)),
    ).toBe(false);
    expect(graph.unresolvedCount).toBe(0);

    // Direction: component/group -> item (non-marker components like Nut -> Windmill)
    expect(graph.edges.some((e) => e.kind === "cost" && e.from === "AnyEnergy" && e.to === "Wood")).toBe(false);
    expect(graph.edges.some((e) => e.kind === "cost" && e.from === "Nut" && e.to === "Windmill")).toBe(true);
    expect(graph.edges.every((e) => !(e.kind === "cost" && (e.from === "TimeToMake" || e.to === "TimeToMake")))).toBe(true);

    // Direction: facility -> output (Production and Produces); Energy links suppressed because Energy is a marker
    expect(graph.edges.some((e) => e.kind === "production" && e.from === "Windmill" && e.to === "Energy")).toBe(false);
    expect(graph.edges.some((e) => e.kind === "production" && e.from === "Apiary" && e.to === "Energy")).toBe(false);
    const visibleProdPair = items
      .flatMap((i) => i.recipes.map((r) => ({ f: i.name, t: r.targetName })))
      .find((x) => x.t && x.t !== "Energy" && x.t !== "Nanites")!;
    expect(graph.edges.some((e) => e.kind === "production" && e.from === visibleProdPair.f && e.to === visibleProdPair.t)).toBe(true);

    // WithAddons metadata preserved on production edges
    const leadEdge = graph.edges.find((e) => e.kind === "production" && e.from === "OreMiningFacility" && e.to === "LeadOre")!;
    expect(leadEdge).toBeDefined();
    expect(leadEdge.addons).toContain("SoftExtractionAddon");

    // All classes have distinct mapped colors
    const clsSet = new Set(items.map((i) => i.className));
    expect(clsSet.size).toBeGreaterThanOrEqual(8);
    const colors = new Set([...clsSet].map(itemBorderColorForClass));
    expect(colors.size).toBe(clsSet.size);
  });
});

describe("ProductionView UI", () => {
  it("loads items into colored-border cards, draws two colored link types, and shows details on selection with ref navigation", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = new ProductionView(host, { getContentFolder: () => resolve(process.cwd(), "../Content") });
    await view.ensureLoaded();

    const cards = host.querySelectorAll<HTMLElement>(".prod-card");
    expect(cards.length).toBeGreaterThanOrEqual(260);

    expect(host.querySelector('.prod-card[data-name="Energy"]')).toBeNull();
    expect(host.querySelector('.prod-card[data-name="Nanites"]')).toBeNull();
    expect(host.querySelector('.prod-card[data-name="AnyEnergy"]')).toBeNull();
    expect(host.querySelector('.prod-card[data-name="EquipmentWear"]')).toBeNull();
    expect(host.querySelector('.prod-card[data-name="TimeToMake"]')).toBeNull();
    expect(host.querySelectorAll(".prod-mark-energy").length).toBeGreaterThanOrEqual(30);
    expect(host.querySelectorAll(".prod-mark-nanites").length).toBeGreaterThanOrEqual(30);

    const energyMarkedCard = host.querySelector<HTMLElement>(".prod-card:has(.prod-mark-energy)")!;
    const nanitesMarkedCard = host.querySelector<HTMLElement>(".prod-card:has(.prod-mark-nanites)")!;
    expect(energyMarkedCard).not.toBeNull();
    expect(nanitesMarkedCard).not.toBeNull();
    expect(energyMarkedCard.querySelector(".prod-card-marks .prod-mark-energy")).not.toBeNull();
    expect(nanitesMarkedCard.querySelector(".prod-card-marks .prod-mark-nanites")).not.toBeNull();

    const windmillCard = host.querySelector<HTMLElement>('.prod-card[data-name="Windmill"]')!;
    expect(windmillCard.style.borderColor).toBe(hexToRgbString(itemBorderColorForClass("TMachine")));
    expect(itemBorderColorForClass("TMachine")).not.toBe(itemBorderColorForClass("TBaseResource"));

    const costEdgePath = host.querySelector<SVGPathElement>('.prod-edge-cost .prod-edge-path')!;
    const prodEdgePath = host.querySelector<SVGPathElement>('.prod-edge-production .prod-edge-path')!;
    expect(costEdgePath.getAttribute("stroke")).toBe(PRODUCTION_COST_LINK_COLOR);
    expect(prodEdgePath.getAttribute("stroke")).toBe(PRODUCTION_OUTPUT_LINK_COLOR);
    expect(costEdgePath.getAttribute("marker-end")).toContain("prod-arrow-cost");
    expect(prodEdgePath.getAttribute("marker-end")).toContain("prod-arrow-output");

    // Select Windmill via card click (pointerdown/up without move)
    windmillCard.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    windmillCard.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));

    expect(windmillCard.classList.contains("selected")).toBe(true);
    const details = host.querySelector(".prod-details-panel")!;
    expect(details.textContent).toContain("Windmill");
    expect(details.textContent).toContain("8601");
    expect(details.textContent).toContain("TimeToMake");
    expect(details.querySelector('.prod-ref-link[data-jump="TimeToMake"]')).toBeNull();

    // EquipmentWear appears in STDCosts list in details but never as a card/jump button
    const wearItem = parseProductionItems(readTopLevelLuaFiles()).items.find((i) =>
      i.costs.some((c) => c.key === "EquipmentWear"),
    );
    expect(wearItem).toBeDefined();
    const wearCard = host.querySelector<HTMLElement>(`.prod-card[data-name="${wearItem!.name}"]`);
    if (wearCard) {
      wearCard.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 5, clientY: 5 }));
      wearCard.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 5, clientY: 5 }));
      const wearDetails = host.querySelector(".prod-details-panel")!;
      expect(wearDetails.textContent).toContain("EquipmentWear");
      expect(wearDetails.querySelector('.prod-ref-link[data-jump="EquipmentWear"]')).toBeNull();
      host.querySelector<HTMLElement>('.prod-card[data-name="Windmill"]')!.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }),
      );
      windmillCard.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    }

    // Jump link inside details navigates to Nut card (visible item)
    const jumpNut = [...details.querySelectorAll<HTMLButtonElement>(".prod-ref-link")].find((b) => b.dataset.jump === "Nut")!;
    expect(jumpNut).toBeDefined();
    jumpNut.click();
    const nutCard = host.querySelector<HTMLElement>('.prod-card[data-name="Nut"]')!;
    expect(nutCard.classList.contains("selected")).toBe(true);
    expect(host.querySelector(".prod-detail-name")?.textContent).toBe("Nut");

    // Filter dims non-matching cards
    const filterInput = host.querySelector<HTMLInputElement>(".prod-filter-input")!;
    filterInput.value = "Windmill";
    filterInput.dispatchEvent(new Event("input"));
    expect(nutCard.classList.contains("filter-dim")).toBe(true);
    expect(windmillCard.classList.contains("filter-match")).toBe(true);

    view.flushSaveView();
    expect(localStorage.getItem("questseditor.productionView.v1")).toContain("Windmill");

    // Auto layout places unconnected cards into a left table grid and craft tree to its right
    (host.querySelector(".prod-layout-btn") as HTMLButtonElement).click();
    const degree = new Map<string, number>();
    for (const gEl of host.querySelectorAll<SVGGElement>(".prod-edge")) {
      const f = gEl.dataset.from!, t = gEl.dataset.to!;
      degree.set(f, (degree.get(f) ?? 0) + 1);
      degree.set(t, (degree.get(t) ?? 0) + 1);
    }
    let maxIsoRight = -Infinity, minTreeLeft = Infinity, isoCount = 0;
    for (const card of cards) {
      const name = card.dataset.name!;
      const x = parseFloat(card.style.left);
      const w = parseFloat(card.style.width);
      if ((degree.get(name) ?? 0) === 0) {
        isoCount++;
        maxIsoRight = Math.max(maxIsoRight, x + w);
      } else {
        minTreeLeft = Math.min(minTreeLeft, x);
      }
    }
    expect(isoCount).toBeGreaterThan(0);
    expect(maxIsoRight).toBeLessThan(minTreeLeft);

    // Restart persistence: fresh ProductionView instance restores exact positions and view
    const posMap = () => {
      const m: Record<string, [string, string]> = {};
      host.querySelectorAll<HTMLElement>(".prod-card").forEach((c) => {
        m[c.dataset.name!] = [c.style.left, c.style.top];
      });
      return m;
    };
    const transformBefore = host.querySelector<HTMLElement>(".prod-world")!.style.transform;
    const beforePos = posMap();

    const host2 = document.createElement("div");
    document.body.appendChild(host2);
    const view2 = new ProductionView(host2, { getContentFolder: () => resolve(process.cwd(), "../Content") });
    await view2.ensureLoaded();
    await new Promise((r) => setTimeout(r, 40));

    expect(host2.querySelectorAll(".prod-card").length).toBe(cards.length);
    const afterPos: Record<string, [string, string]> = {};
    host2.querySelectorAll<HTMLElement>(".prod-card").forEach((c) => {
      afterPos[c.dataset.name!] = [c.style.left, c.style.top];
    });
    expect(afterPos).toEqual(beforePos);
    expect(host2.querySelector<HTMLElement>(".prod-world")!.style.transform).toBe(transformBefore);
  });
});
