import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import * as luaparseModule from "luaparse";
import { cjsDefault } from "../lib/cjsInterop";

const { parse } = cjsDefault(luaparseModule);
import { decodeLuaFile, encodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { applyPatches, quoteLuaString } from "../lua/patch";
import { parseNarrativeCsv } from "../data/csv";
import { buildQuestGraph } from "../model/questGraph";
import type { QuestDefinition } from "../lua/types";

const projectRoot = resolve(process.cwd(), "..");
const questDir = join(projectRoot, "Content/Lua/200_GameProgress");
const frameworkPath = join(projectRoot, "Content/Lua/190_GameProgress.lua");
const csvPath = join(projectRoot, "Content/Localization/NarrativeDialogs.csv");

function listLuaFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listLuaFiles(full));
    } else if (entry.name.endsWith(".lua")) {
      out.push(full);
    }
  }
  return out.sort();
}

function loadAll() {
  const fullPaths = listLuaFiles(questDir);
  const files = fullPaths.map((p) =>
    decodeLuaFile(relative(projectRoot, p).replace(/\\/g, "/"), new Uint8Array(readFileSync(p))),
  );
  const quests: QuestDefinition[] = [];
  for (const f of files) {
    quests.push(...extractQuestsFromLua(f));
  }
  const csvText = readFileSync(csvPath, "utf-8");
  const csvTexts = parseNarrativeCsv(csvText);
  return { files, quests, csvTexts };
}

describe("encoding", () => {
  it("round-trips every quest Lua file byte-for-byte in its original encoding", () => {
    const paths = [frameworkPath, ...listLuaFiles(questDir)];
    let cpCount = 0;
    let utfCount = 0;
    for (const p of paths) {
      const original = new Uint8Array(readFileSync(p));
      const decoded = decodeLuaFile(p, original);
      const reEncoded = encodeLuaFile(decoded);
      expect(reEncoded, p).toEqual(original);
      if (decoded.encoding === "cp1251") cpCount++;
      else utfCount++;
    }
    expect(cpCount).toBeGreaterThan(0);
    expect(utfCount).toBeGreaterThan(0);
  });
});

describe("luaparse over real quest files", () => {
  it("parses all quest Lua files without syntax errors in 5.3 mode", () => {
    const paths = [frameworkPath, ...listLuaFiles(questDir)];
    for (const p of paths) {
      const decoded = decodeLuaFile(p, new Uint8Array(readFileSync(p)));
      expect(() =>
        parse(decoded.text, { luaVersion: "5.3", encodingMode: "none", ranges: true, locations: true }),
      ).not.toThrow();
    }
  });
});

describe("quest extraction", () => {
  it("extracts quests, names, title tokens and StartedOn GameProgress links", () => {
    const { quests, csvTexts } = loadAll();
    const byId = new Map(quests.map((q) => [q.id, q]));

    expect(byId.size).toBeGreaterThanOrEqual(19);
    expect(byId.has("Bootstrap")).toBe(false);
    expect(byId.has("Intro.101")).toBe(true);
    expect(byId.has("TechProgress.Master")).toBe(true);

    const intro101 = byId.get("Intro.101")!;
    expect(intro101.name).toBe("Intro.101");
    expect(intro101.titleToken).toBe("101_Title");
    expect(intro101.startedOnGameProgress).toHaveLength(1);
    expect(intro101.startedOnGameProgress[0].target).toBe("Intro.WELCOME");
    expect(intro101.startedOnGameProgress[0].expectedStates).toEqual([-1]);

    expect(csvTexts.get(intro101.titleToken!)).toContain("Learn character movement");
  });

  it("builds graph edges from prerequisite quest to triggered quest with no unresolved targets", () => {
    const { quests, csvTexts } = loadAll();
    const graph = buildQuestGraph(quests, csvTexts);

    expect(graph.missingTargets).toEqual([]);
    const welcomeTo101 = graph.edges.find((e) => e.from === "Intro.WELCOME" && e.to === "Intro.101");
    expect(welcomeTo101).toBeDefined();
    expect(welcomeTo101!.label).toBe("");

    const bootstrapToTech = graph.edges.find((e) => e.from === "Bootstrap" && e.to === "TechProgress.Master");
    expect(bootstrapToTech).toBeDefined();
    const rootNode = graph.nodes.find((n) => n.id === "Bootstrap")!;
    expect(rootNode.isRoot).toBe(true);
    expect(rootNode.name).toBe("Bootstrap");
    expect(graph.nodes.find((n) => n.id === "TechProgress.Master")?.isRoot).toBeFalsy();

    const node101 = graph.nodes.find((n) => n.id === "Intro.101")!;
    expect(node101.title).toContain("Learn character movement");
  });

  it("shows non-negative trigger states on links, filters out -1, and hides label box when only -1", () => {
    const { quests, csvTexts } = loadAll();
    const q101 = quests.find((q) => q.id === "Intro.101")!;
    const baseLink = q101.startedOnGameProgress[0];
    const withStates = (states: number[], src: string) =>
      quests.map((q) =>
        q.id === "Intro.101"
          ? { ...q, startedOnGameProgress: [{ ...baseLink, expectedStates: states, statesSource: src }] }
          : q,
      );
    expect(buildQuestGraph(withStates([-1], "-1"), csvTexts).edges.find((e) => e.to === "Intro.101")!.label).toBe("");
    expect(buildQuestGraph(withStates([-1, 0], "{-1, 0}"), csvTexts).edges.find((e) => e.to === "Intro.101")!.label).toBe("0");
    expect(buildQuestGraph(withStates([2, 3], "{2, 3}"), csvTexts).edges.find((e) => e.to === "Intro.101")!.label).toBe("2, 3");
  });
});

describe("minimal range-splice patch foundation", () => {
  it("replaces only the target title token span and keeps every other character intact", () => {
    const file = decodeLuaFile(
      "Content/Lua/200_GameProgress/10_Intro/101_Movement.lua",
      new Uint8Array(
        readFileSync(join(projectRoot, "Content/Lua/200_GameProgress/10_Intro/101_Movement.lua")),
      ),
    );
    const [quest] = extractQuestsFromLua(file).filter((q) => q.id === "Intro.101");
    expect(quest.titleTokenSpan).not.toBeNull();
    const span = quest.titleTokenSpan!;
    expect(file.text.slice(span.start, span.end)).toBe('"101_Title"');

    const patched = applyPatches(file.text, [
      { span, text: quoteLuaString("101_Title_Updated") },
    ]);

    expect(patched.slice(0, span.start)).toBe(file.text.slice(0, span.start));
    const tailDelta = '"101_Title_Updated"'.length - '"101_Title"'.length;
    expect(patched.slice(span.start + '"101_Title_Updated"'.length)).toBe(
      file.text.slice(span.end),
    );
    expect(patched.length - file.text.length).toBe(tailDelta);

    const restored = applyPatches(file.text, [{ span, text: file.text.slice(span.start, span.end) }]);
    expect(restored).toBe(file.text);
  });

  it("handles negative state arrays and overlapping-patch protection", () => {
    expect(quoteLuaString('a"b\\c')).toBe('"a\\"b\\\\c"');
    expect(() =>
      applyPatches("0123456789", [
        { span: { start: 0, end: 5 }, text: "a" },
        { span: { start: 4, end: 8 }, text: "b" },
      ]),
    ).toThrow(/Overlapping/);
  });
});
