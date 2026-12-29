// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse as parseLua } from "luaparse";
import { decodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { parseNarrativeCsv } from "../data/csv";
import { DraftSession } from "../model/draftStore";
import { DetailsPanelView } from "../ui/DetailsPanel";
import type { DialogAvatar } from "../data/loadSources";
import type { LoadedFile } from "../lua/types";

beforeAll(() => {
  (HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
  (HTMLElement.prototype as unknown as { releasePointerCapture: () => void }).releasePointerCapture = () => {};
});

function setup(fileName = "102_Enter_Cabin.lua") {
  const projectRoot = resolve(process.cwd(), "..");
  const p = join(projectRoot, "Content/Lua/200_GameProgress/10_Intro", fileName);
  const file: LoadedFile = {
    ...decodeLuaFile("Content/Lua/200_GameProgress/10_Intro/" + fileName, new Uint8Array(readFileSync(p))),
    absPath: p.split("\\").join("/"),
    hash: "h1",
  };
  const quests = extractQuestsFromLua(file);
  const csvBytes = new Uint8Array(readFileSync(join(projectRoot, "Content/Localization/NarrativeDialogs.csv")));
  const csvFile: LoadedFile = { ...decodeLuaFile("Localization/NarrativeDialogs.csv", csvBytes), absPath: "csv", hash: "c1" };
  const csvTexts = parseNarrativeCsv(csvFile.text);

  const iconDir = join(projectRoot, "Content/Data/Icons/Iconsets/5");
  const avatars: DialogAvatar[] = [];
  for (const name of ["0_0.png", "0_1.png"]) {
    avatars.push({
      iconset: 5,
      x: Number(name.split("_")[0]),
      y: Number(name.split("_")[1].split(".")[0]),
      dataUrl: "data:image/png;base64," + readFileSync(join(iconDir, name)).toString("base64"),
    });
  }

  const session = new DraftSession(csvTexts, new Map(), { questNames: quests.map((q) => q.id) });
  return { file, quests, csvFile, session, avatars };
}

describe("PortraitIcon avatar select dropdown", () => {
  it("renders select-like button with 20px thumb and X:Y label, flat icon list, and writes 3-element PortraitIcon", () => {
    const { file, quests, csvFile, session, avatars } = setup();
    const q = quests[0];
    const sd = session.getStageDrafts(q)[0];
    const r0 = sd.dialogue[0];
    const initialY = r0.portraitText;
    const targetOption = initialY === "0" ? { x: 0, y: 1 } : { x: 0, y: 0 };

    const host = document.createElement("div");
    document.body.appendChild(host);
    const details = new DetailsPanelView(host, () => session, () => {}, () => quests, () => avatars);
    details.render(q);

    expect(host.querySelector(".portrait-input")).toBeNull();
    const btn = host.querySelector<HTMLButtonElement>(".portrait-select-btn")!;
    const row = btn.closest(".field-label-row")!;
    const rowLabels = [...row.querySelectorAll(".field-label")].map((e) => e.textContent);
    expect(rowLabels).not.toContain("Replica");
    expect(rowLabels).not.toContain("PortraitIcon");
    const kids = [...row.children];
    const btnIdx = kids.findIndex((el) => el.classList.contains("portrait-select"));
    const sepIdx = kids.findIndex((el) => el.classList.contains("portrait-rep-sep"));
    const tokIdx = kids.findIndex((el) => el.classList.contains("token-input"));
    expect(btnIdx).toBeGreaterThanOrEqual(0);
    expect(sepIdx).toBe(btnIdx + 1);
    expect(tokIdx).toBe(sepIdx + 1);
    expect(kids[sepIdx].textContent).toBe(":");
    expect(btn.textContent).toContain(`${r0.portraitXText}:${r0.portraitText}`);
    expect(btn.querySelector<HTMLImageElement>(".portrait-thumb")).not.toBeNull();
    expect(btn.classList.contains("invalid")).toBe(false);

    btn.click();
    const menu = btn.parentElement!.querySelector<HTMLElement>(".portrait-select-menu")!;
    expect(menu.hidden).toBe(false);
    const opts = [...menu.querySelectorAll<HTMLElement>(".portrait-select-option")];
    const xyOpts = opts;
    expect(xyOpts.map((o) => o.textContent)).toEqual(["0:0", "0:1"]);
    for (const o of xyOpts) {
      expect(o.querySelector<HTMLImageElement>(".portrait-thumb")?.width).toBe(20);
    }

    const target = xyOpts.find((o) => o.dataset.y === String(targetOption.y))!;
    target.click();
    expect(menu.hidden).toBe(true);
    expect(sd.dialogue[0].portraitText).toBe(String(targetOption.y));
    expect(sd.dialogue[0].portraitXText).toBe("0");
    expect(sd.dialogue[0].portraitSetText).toBe("5");
    expect(session.isQuestDirty(q)).toBe(true);

    const plan = session.buildSavePlan(quests, [file], csvFile);
    expect(plan.errors).toEqual([]);
    const w = plan.writes.find((x) => x.path === file.absPath)!;
    const patched = decodeLuaFile("p.lua", new Uint8Array(w.newBytes)).text;
    expect(() => parseLua(patched, { luaVersion: "5.3" })).not.toThrow();
    const re = extractQuestsFromLua({ ...file, text: patched })[0];
    expect(re.stages[0].dialogue?.[0].portraitSource).toBe(`{5, 0, ${targetOption.y}}`);
    expect(re.stages[0].dialogue?.[0].portraitIconset?.value).toBe(5);
    expect(re.stages[0].dialogue?.[0].portraitX?.value).toBe(0);
    // Other replicas untouched
    expect(re.stages[0].dialogue?.[1].portraitSource).toBe(q.stages[0].dialogue?.[1].portraitSource);
  });

  it("defaults new replicas to None (red, unsaveable) and never offers None as a selectable option", () => {
    const { file, quests, csvFile, session, avatars } = setup("101_Movement.lua");
    const q = quests[0];
    const host = document.createElement("div");
    document.body.appendChild(host);
    const details = new DetailsPanelView(host, () => session, () => {}, () => quests, () => avatars);
    details.render(q);

    // Existing valid replica: dropdown only has avatar options, no None
    const firstBtn = host.querySelector<HTMLButtonElement>(".portrait-select-btn")!;
    firstBtn.click();
    const firstMenu = firstBtn.parentElement!.querySelector<HTMLElement>(".portrait-select-menu")!;
    expect([...firstMenu.querySelectorAll(".portrait-select-option")].map((o) => o.textContent)).toEqual(["0:0", "0:1"]);
    firstBtn.click(); // close

    // Add new replica -> defaults to None, red, blocks Save
    const sd = session.getStageDrafts(q)[0];
    session.addReplicaDraftToStage(sd, q);
    details.render(q);
    const newDraft = sd.dialogue[sd.dialogue.length - 1];
    expect(newDraft.portraitText).toBe("");
    const btns = [...host.querySelectorAll<HTMLButtonElement>(".portrait-select-btn")];
    const newBtn = btns[btns.length - 1];
    expect(newBtn.classList.contains("invalid")).toBe(true);
    expect(newBtn.textContent).toContain("None");

    const plan = session.buildSavePlan(quests, [file], csvFile);
    expect(plan.writes).toEqual([]);
    expect(plan.errors.some((e) => e.includes("PortraitIcon"))).toBe(true);

    // Pick avatar for the new replica -> valid, and reopening menu has no None to revert to
    newBtn.click();
    const newMenu = newBtn.parentElement!.querySelector<HTMLElement>(".portrait-select-menu")!;
    expect([...newMenu.querySelectorAll(".portrait-select-option")].map((o) => o.textContent)).toEqual(["0:0", "0:1"]);
    newMenu.querySelector<HTMLElement>('.portrait-select-option[data-y="1"]')!.click();

    expect(newBtn.classList.contains("invalid")).toBe(false);
    expect(newDraft.portraitText).toBe("1");
    newBtn.click();
    expect([...newMenu.querySelectorAll(".portrait-select-option")].map((o) => o.textContent)).toEqual(["0:0", "0:1"]);
    newBtn.click();

    const plan2 = session.buildSavePlan(quests, [file], csvFile);
    expect(plan2.errors).toEqual([]);
  });

  it("inserts PortraitIcon field when replica originally had none", () => {
    const { file, quests, csvFile } = setup("101_Movement.lua");
    const stripped = file.text.replace(/PortraitIcon\s*=\s*\{[^}]*\}\s*,?/, "");
    expect(stripped).not.toBe(file.text);
    const strippedFile: LoadedFile = { ...file, text: stripped };
    const q2 = extractQuestsFromLua(strippedFile).find((x) => x.id === quests[0].id)!;
    expect(q2.stages[0].dialogue?.[0].portraitValueSpan).toBeNull();

    const csvTexts = parseNarrativeCsv(decodeLuaFile("csv", new Uint8Array(readFileSync(csvFilePath()))).text);
    const fresh = new DraftSession(csvTexts, new Map());
    const d = fresh.getStageDrafts(q2)[0].dialogue[0];
    d.portraitSetText = "5";
    d.portraitXText = "0";
    d.portraitText = "1";

    const plan = fresh.buildSavePlan([q2], [strippedFile], csvFile);
    expect(plan.errors).toEqual([]);
    const w = plan.writes.find((x) => x.path === strippedFile.absPath)!;
    const patched = decodeLuaFile("p.lua", new Uint8Array(w.newBytes)).text;
    expect(() => parseLua(patched, { luaVersion: "5.3" })).not.toThrow();
    const re = extractQuestsFromLua({ ...strippedFile, text: patched })[0];
    expect(re.stages[0].dialogue?.[0].portraitSource).toBe("{5, 0, 1}");
  });
});

function csvFilePath(): string {
  return join(resolve(process.cwd(), ".."), "Content/Localization/NarrativeDialogs.csv");
}
