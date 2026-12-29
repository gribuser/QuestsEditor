import { invoke } from "@tauri-apps/api/core";
import { decodeLuaFile } from "../lua/encoding";
import type { LoadedFile } from "../lua/types";

interface RawFile {
  path: string;
  absPath: string;
  hash: string;
  bytes: number[];
}

interface RawProductionPayload {
  folder: string;
  lua_files: RawFile[];
}

export interface LoadedProductionFiles {
  folder: string;
  files: LoadedFile[];
}

export async function loadProductionFilesFromTauri(folderPath: string): Promise<LoadedProductionFiles> {
  const raw = await invoke<RawProductionPayload>("load_production_sources", { folderPath });
  const files = raw.lua_files.map((f) => ({
    ...decodeLuaFile(f.path, new Uint8Array(f.bytes)),
    absPath: f.absPath,
    hash: f.hash,
  }));
  return { folder: raw.folder, files };
}
