import { invoke } from "@tauri-apps/api/core";
import { decodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { parseNarrativeCsv } from "./csv";
import { parsePoFile, type PoLanguageSource } from "../po/poFile";
import type { CatalogItem } from "../triggers/triggerCatalog";
import type { LoadedFile, QuestDefinition } from "../lua/types";
export type { LoadedFile } from "../lua/types";

interface RawFile {
  path: string;
  absPath: string;
  hash: string;
  bytes: number[];
}

interface RawPoLang {
  lang: string;
  po_files: RawFile[];
}

export interface DialogAvatar {
  iconset: number;
  x: number;
  y: number;
  dataUrl: string;
}

interface RawPayload {
  folder: string;
  lua_files: RawFile[];
  csv_file: RawFile | null;
  po_languages?: RawPoLang[];
  catalog?: CatalogItem[];
  avatars?: DialogAvatar[];
}

export interface LoadedQuestData {
  folder: string;
  files: LoadedFile[];
  quests: QuestDefinition[];
  csvTexts: Map<string, string>;
  csvFile: LoadedFile | null;
  poSources: Map<string, PoLanguageSource>;
  catalog: CatalogItem[];
  avatars: DialogAvatar[];
  parseErrors: string[];
}

function decodeRawFile(f: RawFile): LoadedFile {
  return { ...decodeLuaFile(f.path, new Uint8Array(f.bytes)), absPath: f.absPath, hash: f.hash };
}

export async function loadQuestSourcesFromTauri(folderPath: string): Promise<LoadedQuestData> {
  const raw = await invoke<RawPayload>("load_quest_sources", { folderPath });

  const files: LoadedFile[] = [];
  const questsById = new Map<string, QuestDefinition>();
  const parseErrors: string[] = [];

  for (const f of raw.lua_files) {
    const decoded = decodeRawFile(f);
    files.push(decoded);
    try {
      const quests = extractQuestsFromLua(decoded);
      for (const q of quests) {
        questsById.set(q.id, q);
      }
    } catch (err) {
      parseErrors.push(`${f.path}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const csvFile = raw.csv_file ? decodeRawFile(raw.csv_file) : null;
  const csvTexts = parseNarrativeCsv(csvFile ? csvFile.text : "");

  const poSources = new Map<string, PoLanguageSource>();
  for (const langGroup of raw.po_languages ?? []) {
    const chosen =
      langGroup.po_files.find((f) => f.path.toLowerCase().endsWith("primitive.po")) ?? langGroup.po_files[0];
    if (!chosen) {
      continue;
    }
    const loaded = decodeRawFile(chosen);
    poSources.set(langGroup.lang, {
      lang: langGroup.lang,
      label: langGroup.lang.slice(0, 2).toUpperCase(),
      file: loaded,
      parsed: parsePoFile(loaded.text),
    });
  }

  return {
    folder: raw.folder,
    files,
    quests: [...questsById.values()],
    csvTexts,
    csvFile,
    poSources,
    catalog: raw.catalog ?? [],
    avatars: raw.avatars ?? [],
    parseErrors,
  };
}
