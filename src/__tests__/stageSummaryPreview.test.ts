// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { decodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { parseNarrativeCsv } from "../data/csv";
import { DraftSession } from "../model/draftStore";
import { DetailsPanelView } from "../ui/DetailsPanel";
import type { LoadedFile } from "../lua/types";

describe("stage summary counts and closed-state preview", () => {
  it("shows (R n, S m) counts, stripped preview lines, and hides preview via CSS when open", () => {
    const projectRoot = resolve(process.cwd(), "..");
    const p = join(projectRoot, "Content/Lua/200_GameProgress/10_Intro/101_Movement.lua");
    const file: LoadedFile = {
      ...decodeLuaFile("Content/Lua/200_GameProgress/10_Intro/101_Movement.lua", new Uint8Array(readFileSync(p))),
      absPath: p.split("\\").join("/"),
      hash: "h1",
    };
    const quests = extractQuestsFromLua(file);
    const q = quests[0];
    const csvBytes = new Uint8Array(readFileSync(join(projectRoot, "Content/Localization/NarrativeDialogs.csv")));
    const csvTexts = parseNarrativeCsv(decodeLuaFile("csv", csvBytes).text);
    const session = new DraftSession(csvTexts, new Map(), {
      catalog: [],
      questNames: quests.map((x) => x.id),
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const details = new DetailsPanelView(host, () => session, () => {}, () => quests);
    details.render(q);

    const firstDetails = host.querySelector(".stage-details") as HTMLDetailsElement;
    const summary = firstDetails.querySelector(".stage-summary")!;
    const counts = summary.querySelector(".stage-summary-counts")!.textContent;
    const sd0 = session.getStageDrafts(q)[0];
    const presentReps = sd0.dialogue.filter((x) => x.present);
    expect(counts).toBe(` (R ${presentReps.length}, S ${q.stages.length})`);

    const lines = summary.querySelectorAll(".stage-summary-preview-line");
    expect(lines.length).toBe(2);
    expect(lines[0].textContent).toMatch(/^Hint: /);
    expect(lines[1].textContent).toMatch(/^Replicas: /);
    expect(lines[1].textContent!.startsWith("Replicas: Leto: ")).toBe(true);
    expect(lines[1].textContent).not.toContain("<");

    const css = readFileSync(join(process.cwd(), "src/styles.css"), "utf8");
    expect(css).toMatch(/\.stage-details\[open\] > summary\.stage-summary \.stage-summary-preview\s*\{\s*display:\s*none/);
  });
});
