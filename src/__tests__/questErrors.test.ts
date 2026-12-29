// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { decodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { parseNarrativeCsv } from "../data/csv";
import { DraftSession } from "../model/draftStore";
import { computeQuestErrorReasons } from "../model/questErrors";
import { buildQuestGraph } from "../model/questGraph";
import { QuestCanvasView } from "../canvas/QuestCanvas";
import type { DialogAvatar } from "../data/loadSources";
import type { LoadedFile, QuestDefinition } from "../lua/types";

beforeAll(() => {
  (HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
  (HTMLElement.prototype as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {};
});

const avatars: DialogAvatar[] = [
  { iconset: 5, x: 0, y: 0, dataUrl: "data:image/png;base64,AA==" },
  { iconset: 5, x: 0, y: 1, dataUrl: "data:image/png;base64,AA==" },
];

function setup() {
  const projectRoot = resolve(process.cwd(), "..");
  const dir = join(projectRoot, "Content/Lua/200_GameProgress/10_Intro");
  const files: LoadedFile[] = readdirSync(dir)
    .filter((n) => ["101_Movement.lua", "102_Enter_Cabin.lua", "104_Take_Energy.lua"].includes(n))
    .map((n) => ({
      ...decodeLuaFile("Lua/200_GameProgress/10_Intro/" + n, new Uint8Array(readFileSync(join(dir, n)))),
      absPath: join(dir, n).replace(/\\/g, "/"),
      hash: "h",
    }));
  const quests: QuestDefinition[] = [];
  for (const f of files) quests.push(...extractQuestsFromLua(f));
  const csv = parseNarrativeCsv(
    decodeLuaFile("csv", new Uint8Array(readFileSync(join(projectRoot, "Content/Localization/NarrativeDialogs.csv")))).text,
  );
  const session = new DraftSession(csv, new Map(), { questNames: quests.map((q) => q.id) });
  return { quests, session };
}

describe("quest canvas error red asterisks", () => {
  it("flags each of the five error cases and clears them when fixed", () => {
    const { quests, session } = setup();
    const q = quests.find((x) => x.id === "Intro.102") || quests[0];

    const prog = session.getTriggerSectionDraft(q, "ProgressOn");
    if (!prog.filters.some((f) => f.present)) {
      prog.filters.push({
        origIndex: null, present: true, eventName: "DirectTrigger", initialEventName: "",
        value: { kind: "Direct" }, initialValue: { kind: "Direct" },
      } as unknown as (typeof prog.filters)[number]);
    }
    expect(computeQuestErrorReasons(q, session, avatars)).toEqual([]);

    // 1a. Portrait None -> 1 error, then fix
    const sd0 = session.getStageDrafts(q)[0];
    const savedPortrait = sd0.dialogue[0].portraitText;
    sd0.dialogue[0].portraitText = "";
    expect(computeQuestErrorReasons(q, session, avatars)).toEqual([
      expect.stringContaining("portrait"),
    ]);
    // 1b. Nonexistent portrait image {5, 9, 9}
    sd0.dialogue[0].portraitText = "99";
    sd0.dialogue[0].portraitXText = "9";
    sd0.dialogue[0].portraitSetText = "5";
    expect(computeQuestErrorReasons(q, session, avatars).length).toBe(1);
    sd0.dialogue[0].portraitText = savedPortrait;
    sd0.dialogue[0].portraitXText = "0";
    expect(computeQuestErrorReasons(q, session, avatars)).toEqual([]);

    // 2. No stages at all
    const noStageQuest: QuestDefinition = { ...q, id: "Synthetic.NoStages", stages: [] };
    const errs = computeQuestErrorReasons(noStageQuest, session, avatars);
    expect(errs.some((r) => r.includes("no stages"))).toBe(true);
    expect(errs.some((r) => r.includes("First stage"))).toBe(false);

    // 3. First stage has ProgressOn triggers
    const firstProg = sd0.progressOnTrigger!;
    const hadFirstTrig = firstProg.filters.some((f) => f.present);
    if (!hadFirstTrig) {
      firstProg.filters.push({
        origIndex: null, present: true, eventName: "DirectTrigger", initialEventName: "",
        value: { kind: "Direct" }, initialValue: { kind: "Direct" },
      } as unknown as (typeof firstProg.filters)[number]);
    }
    expect(computeQuestErrorReasons(q, session, avatars).some((r) => r.includes("First stage has ProgressOn triggers"))).toBe(true);
    if (!hadFirstTrig) firstProg.filters.pop();
    expect(computeQuestErrorReasons(q, session, avatars)).toEqual([]);

    // 4. First stage has no valid replica (present but empty token, or all removed)
    const reps = sd0.dialogue;
    const origReps = structuredClone(reps);
    sd0.dialogue = reps.map((r) => ({ ...r, present: false }));
    expect(computeQuestErrorReasons(q, session, avatars).some((r) => r.includes("First stage has no valid replica"))).toBe(true);
    // One present but blank token still not valid
    sd0.dialogue = [{ ...origReps[0], present: true, tokenText: "   " }];
    expect(computeQuestErrorReasons(q, session, avatars).some((r) => r.includes("First stage has no valid replica"))).toBe(true);
    sd0.dialogue = origReps;
    expect(computeQuestErrorReasons(q, session, avatars)).toEqual([]);

    // 5. Quest has no branch ProgressOn triggers
    const origFilters = [...prog.filters];
    prog.filters = [];
    expect(computeQuestErrorReasons(q, session, avatars)).toEqual([
      "Quest has no ProgressOn triggers",
    ]);
    prog.filters = origFilters;
    expect(computeQuestErrorReasons(q, session, avatars)).toEqual([]);
  });

  it("renders red asterisk badges in card bottom-right strip with tooltips and hides when clean", () => {
    const { quests, session } = setup();
    const q = quests[0];
    const host = document.createElement("div");
    document.body.appendChild(host);
    const canvas = new QuestCanvasView(host, { onOpenFolder() {}, onReload() {}, onSave() {}, onSelectQuest() {} });
    const graph = buildQuestGraph(quests, session.getCsvSnapshot());
    canvas.setGraph(graph);

    const map = new Map<string, string[]>();
    map.set(q.id, ["Error A", "Error B", "Error C"]);
    canvas.setQuestErrors(map);

    const card = host.querySelector<HTMLElement>(`.quest-card[data-quest-id="${q.id}"]`)!;
    const stars = [...card.querySelectorAll<HTMLElement>(".quest-error-star")];
    expect(stars.length).toBe(3);
    expect(stars[0].textContent).toBe("*");
    expect(stars[0].title).toBe("Error A");
    expect(card.querySelector(".card-bottom-marks")).not.toBeNull();

    // Clean -> stars removed & hidden
    canvas.setQuestErrors(new Map());
    const box = card.querySelector<HTMLElement>(".card-error-stars")!;
    expect(box.children.length).toBe(0);
    expect(box.style.display).toBe("none");

    // Root card never gets error stars from card map markup
    const rootCard = host.querySelector<HTMLElement>('.quest-card[data-quest-id="Bootstrap"]')!;
    expect(rootCard.querySelector(".card-error-stars")).toBeNull();
  });
});
