// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildReplicaLines, stripMarkupTags, buildQuestGraph } from "../model/questGraph";
import { decodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { parseNarrativeCsv } from "../data/csv";
import { QuestCanvasView } from "../canvas/QuestCanvas";
import type { QuestDefinition } from "../lua/types";

describe("replica lines on cards", () => {
  it("strips <b>, </>, and <{N}> tags as in the example", () => {
    expect(stripMarkupTags("<b>Leto:</> I don't")).toBe("Leto: I don't");
    expect(stripMarkupTags("<{0}>• Reach</> the <b>cabin</>")).toBe("• Reach the cabin");
    const lines = buildReplicaLines(["a", "b"], (tok) =>
      tok === "a" ? "<b>Leto:</> I don't have much energy" : "<{0}>Second</> line",
    );
    expect(lines).toEqual(["Leto: I don't have much energy", "Second line"]);
  });

  it("renders replica lines on canvas cards instead of StartedOn links, with CSS ellipsis and overflow-y scroll", () => {
    const projectRoot = resolve(process.cwd(), "..");
    const dir = join(projectRoot, "Content/Lua/200_GameProgress/10_Intro");
    const quests: QuestDefinition[] = [];
    for (const name of ["101_Movement.lua", "102_Enter_Cabin.lua"]) {
      const p = join(dir, name);
      quests.push(...extractQuestsFromLua(decodeLuaFile(name, new Uint8Array(readFileSync(p)))));
    }
    const csv = parseNarrativeCsv(readFileSync(join(projectRoot, "Content/Localization/NarrativeDialogs.csv"), "utf-8"));

    const container = document.createElement("div");
    document.body.appendChild(container);
    const canvas = new QuestCanvasView(container, {
      onOpenFolder() {}, onReload() {}, onSave() {}, onSelectQuest() {},
    });
    canvas.setGraph(buildQuestGraph(quests, csv));

    const c101 = container.querySelector<HTMLElement>('.quest-card[data-quest-id="Intro.101"]')!;
    const c102 = container.querySelector<HTMLElement>('.quest-card[data-quest-id="Intro.102"]')!;

    expect(c101.querySelector(".card-links")).toBeNull();
    const box101 = c101.querySelector<HTMLElement>(".card-replicas")!;
    expect(box101).not.toBeNull();
    const lines101 = box101.querySelectorAll(".card-replica");
    expect(lines101.length).toBe(1);
    expect(lines101[0].textContent).toContain("Leto:");
    expect(lines101[0].textContent).not.toContain("<");

    const h101 = parseInt(c101.style.height, 10);
    const h102 = parseInt(c102.style.height, 10);
    expect(h101).toBeLessThan(170); // short content -> short card
    expect(h102).toBeGreaterThan(h101); // more replicas -> taller card
    expect(h102).toBeLessThan(280); // capped

    // Synthetic many-replica node to check cap height stays bounded
    const many = { ...buildQuestGraph(quests, csv).nodes[0], replicas: Array.from({ length: 30 }, (_, i) => "Line " + i) };
    const gMany = { ...buildQuestGraph(quests, csv), nodes: [many] };
    canvas.setGraph(gMany);
    const tallCard = container.querySelector<HTMLElement>(".quest-card")!;
    expect(parseInt(tallCard.style.height, 10)).toBeLessThan(280);

    const css = readFileSync(join(projectRoot, "QuestsEditor/src/styles.css"), "utf8");
    expect(css).toContain(".card-replicas");
    expect(css).toContain("overflow-y: auto");
    expect(css).toContain("text-overflow: ellipsis");
  });
});
