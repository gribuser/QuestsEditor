import { invoke } from "@tauri-apps/api/core";
import { decodeLuaFile } from "../lua/encoding";
import { extractQuestsFromLua } from "../lua/parseQuests";
import { parseNarrativeCsv } from "./csv";
import type { LoadedFile, QuestDefinition } from "../lua/types";
export type { LoadedFile } from "../lua/types";

interface RawFile {
  path: string;
  absPath: string;
  hash: string;
  bytes: number[];
}

interface RawPayload {
  folder: string;
  lua_files: RawFile[];
  csv_file: RawFile | null;
}

export interface LoadedQuestData {
  folder: string;
  files: LoadedFile[];
  quests: QuestDefinition[];
  csvTexts: Map<string, string>;
  csvFile: LoadedFile | null;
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

  return {
    folder: raw.folder,
    files,
    quests: [...questsById.values()],
    csvTexts,
    csvFile,
    parseErrors,
  };
}
