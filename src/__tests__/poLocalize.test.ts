import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { decodeLuaFile, encodeLuaFile } from "../lua/encoding";
import { applyPatches } from "../lua/patch";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { parseNarrativeCsv } from "../data/csv";
import { buildPoEntryBlock, buildPoPatches, encodePoStringValue, parsePoFile } from "../po/poFile";
import { DraftSession } from "../model/draftStore";
import type { LoadedFile, QuestDefinition } from "../lua/types";

const projectRoot = resolve(process.cwd(), "..");
const poPath = join(projectRoot, "Content/Localization/Primitive/ru-RU/Primitive.po");

function loadPoSource() {
  const raw = new Uint8Array(readFileSync(poPath));
  const file: LoadedFile = {
    ...decodeLuaFile("Localization/Primitive/ru-RU/Primitive.po", raw),
    absPath: poPath.split("\\").join("/"),
    hash: "po-h0",
  };
  const parsed = parsePoFile(file.text);
  return { lang: "ru-RU", label: "RU", file, parsed };
}

function loadQuestData() {
  const questDir = join(projectRoot, "Content/Lua/200_GameProgress/10_Intro");
  const paths = [
    join(projectRoot, "Content/Lua/190_GameProgress.lua"),
    ...readdirSync(questDir).filter((n) => n.endsWith(".lua")).map((n) => join(questDir, n)),
  ];
  const files: LoadedFile[] = paths.map((p) => {
    const bytes = new Uint8Array(readFileSync(p));
    return {
      ...decodeLuaFile(relative(projectRoot, p).split("\\").join("/"), bytes),
      absPath: p.split("\\").join("/"),
      hash: "f" + bytes.length,
    };
  });
  const csvBytes = new Uint8Array(readFileSync(join(projectRoot, "Content/Localization/NarrativeDialogs.csv")));
  const csvFile: LoadedFile = {
    ...decodeLuaFile("Localization/NarrativeDialogs.csv", csvBytes),
    absPath: join(projectRoot, "Content/Localization/NarrativeDialogs.csv").split("\\").join("/"),
    hash: "csv0",
  };
  const quests: QuestDefinition[] = [];
  for (const f of files) quests.push(...extractQuestsFromLua(f));
  const csvTexts = parseNarrativeCsv(csvFile.text);
  return { files, csvFile, quests, csvTexts };
}

describe(".po parser (Unreal gettext subset)", () => {
  it("round-trips original ru-RU .po file byte-for-byte including BOM", () => {
    const raw = new Uint8Array(readFileSync(poPath));
    const decoded = decodeLuaFile(poPath, raw);
    expect(decoded.hasBom).toBe(true);
    expect(decoded.encoding).toBe("utf-8");
    expect(encodeLuaFile(decoded)).toEqual(raw);
  });

  it("extracts NarrativeDialogs entries with exact msgstr spans, empty msgstr and multiline strings", () => {
    const src = loadPoSource();
    expect(src.parsed.entries.size).toBeGreaterThan(0);
    expect(src.parsed.entries.get("100_Hint")?.msgstr).toContain("Используйте");
    expect(src.parsed.entries.get("101_Title")?.msgstr).toBe("");

    const e = src.parsed.entries.get("100_Hint")!;
    const spanText = src.file.text.slice(e.msgstrSpan.start, e.msgstrSpan.end);
    expect(spanText.startsWith('"') && spanText.endsWith('"')).toBe(true);
    expect(src.parsed.lastNarrativeInsertPos).toBeGreaterThan(e.msgstrSpan.end);
  });

  it("parses multiline msgstr string continuations and escapes", () => {
    const sample = [
      'msgctxt "NarrativeDialogs,T1"',
      'msgid "Hello"',
      'msgstr "line one\\n"',
      '"line two \\"quoted\\""',
      "",
      'msgctxt "NarrativeDialogs,T2"',
      'msgid "Second"',
      'msgstr "Текст"',
      "",
    ].join("\n");
    const p = parsePoFile(sample);
    expect(p.entries.get("T1")?.msgstr).toBe('line one\nline two "quoted"');
    expect(p.entries.get("T2")?.msgstr).toBe("Текст");

    // Minimal patch replacing multi-line span produces valid single literal and leaves neighbors intact
    const t1 = p.entries.get("T1")!;
    const patches = buildPoPatches(sample, p, new Map([["T1", 'new "value"']]), () => "", "\n");
    expect(patches).toHaveLength(1);
    const patched = applyPatches(sample, patches);
    const expectedLit = encodePoStringValue('new "value"');
    expect(patched.slice(t1.msgstrSpan.start, t1.msgstrSpan.start + expectedLit.length)).toBe(expectedLit);
    const p2 = parsePoFile(patched);
    expect(p2.entries.get("T1")?.msgstr).toBe('new "value"');
    expect(p2.entries.get("T2")?.msgstr).toBe("Текст");
  });

  it("does not escape backslashes (literal \\n stays single \\n) and writes msgid identical to Unreal .po", () => {
    const literalBackslashN = "Строка 1\\nСтрока 2 с \"кавычками\"";
    const encoded = encodePoStringValue(literalBackslashN);
    expect(encoded).toBe('"Строка 1\\nСтрока 2 с \\"кавычками\\""');
    expect(encoded).not.toContain("\\\\n");

    const { csvTexts } = loadQuestData();
    const enHint101 = csvTexts.get("101_Hint")!;
    expect(enHint101).toContain("\\n");
    const enPoPath = join(projectRoot, "Content/Localization/Primitive/en/Primitive.po");
    const enPoText = decodeLuaFile(enPoPath, new Uint8Array(readFileSync(enPoPath))).text;
    const enPo = parsePoFile(enPoText);
    const e101 = enPo.entries.get("101_Hint")!;
    const msgidLine = `msgid ${encodePoStringValue(enHint101)}`;
    expect(enPoText.slice(e101.blockSpan.start, e101.blockSpan.end)).toContain(msgidLine);

    const block = buildPoEntryBlock("999_Hint", enHint101, literalBackslashN);
    expect(block).toContain(msgidLine);
    expect(block).toContain('msgstr "Строка 1\\nСтрока 2 с \\"кавычками\\""');
  });
});

describe("DraftSession with .po localization tabs", () => {
  it("writes only .po msgstr span on RU edit (not CSV or Lua), tracks dirty via lastSaved, and supports Undo after Save", () => {
    const po = loadPoSource();
    const { files, csvFile, quests, csvTexts } = loadQuestData();
    const session = new DraftSession(csvTexts, new Map([["ru-RU", po]]));

    const q120 = quests.find((q) => q.id === "Intro.120")!;
    const hintToken = q120.stages[0].hint!.token!;
    expect(hintToken).toBe("120_Hint");
    const origRu = po.parsed.entries.get(hintToken)!.msgstr;

    expect(session.getTextForLang("ru-RU", hintToken)).toBe(origRu);
    expect(session.getTextForLang("en", hintToken)).toContain("Select");

    session.checkpoint();
    session.setTextForLang("ru-RU", hintToken, 'Русский текст "подсказки"\nвторая строка');
    expect(session.isQuestDirty(q120)).toBe(true);
    expect(session.getTextForLang("en", hintToken)).not.toContain("Русский");

    const plan = session.buildSavePlan(quests, files, csvFile);
    expect(plan.errors).toEqual([]);
    expect(plan.writes).toHaveLength(1);
    const w = plan.writes[0];
    expect(w.path).toBe(po.file.absPath);

    const poDecoded = decodeLuaFile("p.po", new Uint8Array(w.newBytes));
    expect(poDecoded.hasBom).toBe(true);
    const reParsed = parsePoFile(poDecoded.text);
    expect(reParsed.entries.size).toBe(po.parsed.entries.size);
    expect(reParsed.entries.get(hintToken)!.msgstr).toBe('Русский текст "подсказки"\nвторая строка');
    // Untouched other entry stays identical
    expect(reParsed.entries.get("100_Hint")!.msgstr).toBe(po.parsed.entries.get("100_Hint")!.msgstr);

    session.markSaved(files, csvFile, { [w.path]: "po-h1" }, plan.plannedTexts);
    expect(session.isQuestDirty(q120)).toBe(false);
    expect(po.file.hash).toBe("po-h1");
    expect(session.canUndo).toBe(true);
  });

  it("appends missing tokens as standard Unreal .po blocks near NarrativeDialogs entries and supports multiple new blocks", () => {
    const po = loadPoSource();
    const desired = new Map([
      ["120_NewHint_1", "Первая новая строка"],
      ["120_NewHint_2", "Вторая новая строка"],
    ]);
    const patches = buildPoPatches(po.file.text, po.parsed, desired, (t) => `EN text for ${t}`, "\n");
    const patched = applyPatches(po.file.text, patches);
    const re = parsePoFile(patched);

    expect(re.entries.size).toBe(po.parsed.entries.size + 2);
    expect(re.entries.get("120_NewHint_1")!.msgstr).toBe("Первая новая строка");
    expect(re.entries.get("120_NewHint_2")!.msgstr).toBe("Вторая новая строка");
    expect(patched).toContain(buildPoEntryBlock("120_NewHint_1", "EN text for 120_NewHint_1", "Первая новая строка"));

    // New entries sit right after existing NarrativeDialogs group
    const lastExistingKey = [...po.parsed.entries.keys()].pop()!;
    const firstNewIdx = patched.indexOf("NarrativeDialogs,120_NewHint_1");
    const lastOldIdx = patched.lastIndexOf("NarrativeDialogs," + lastExistingKey);
    expect(lastOldIdx).toBeGreaterThan(0);
    expect(firstNewIdx).toBeGreaterThan(lastOldIdx);
    expect(re.entries.get("100_Hint")!.msgstr).toBe(po.parsed.entries.get("100_Hint")!.msgstr);
  });
});
