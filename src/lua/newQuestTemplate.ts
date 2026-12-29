import { quoteLuaString } from "./patch";

export interface NewQuestStageLuaInput {
  isFirst: boolean;
  hintPresent: boolean;
  hintToken: string;
  numParams: number;
  iconX: number | null;
  iconY: number | null;
  marker3d: number | null;
  flags: number[];
  progressOnLua: string | null;
  replicas: Array<{ token: string; set: number; x: number; y: number }>;
}

export interface NewQuestAssignmentLuaInput {
  id: string;
  titleToken: string;
  startedOnLua: string | null;
  progressOnLua: string | null;
  stages: NewQuestStageLuaInput[];
  lineEnd: string;
}

export function defaultQuestTokenBase(id: string): string {
  const trailingNum = id.trim().match(/(\d+)\s*$/);
  if (trailingNum) {
    return trailingNum[1];
  }
  return id.trim().replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "Quest";
}

export function buildInitialQuestAssignmentLua(opts: {
  id: string;
  startedOnQuestId: string | null;
  titleToken: string;
  hintToken: string;
  replicaToken: string;
  lineEnd: string;
}): string {
  const e = opts.lineEnd;
  const branchLines: string[] = [];
  if (opts.startedOnQuestId) {
    branchLines.push(
      `\tStartedOn = {${e}\t\tTriggers = {${e}\t\t\t[P2PDOM.GameProgressEvents.GameProgress] = {${e}\t\t\t\t[${quoteLuaString(opts.startedOnQuestId)}] = {-1},${e}\t\t\t},${e}\t\t},${e}\t},`,
    );
  }
  branchLines.push(
    `\tPlayerQuest = {${e}` +
      `\t\tTitle = { TextToken = ${quoteLuaString(opts.titleToken)} },${e}` +
      `\t\tStages = {${e}` +
      `\t\t\t{${e}` +
      `\t\t\t\tHint = { TextToken = ${quoteLuaString(opts.hintToken)}, NumParams = 0 },${e}` +
      `\t\t\t\tDialogue = {${e}` +
      `\t\t\t\t\t{ TextToken = ${quoteLuaString(opts.replicaToken)}, PortraitIcon = {5, 0, 0} },${e}` +
      `\t\t\t\t},${e}` +
      `\t\t\t},${e}` +
      `\t\t},${e}` +
      `\t},`,
  );
  return `GameProgress[${quoteLuaString(opts.id)}] = TGameProgressBranch:New({${e}${branchLines.join(e)}${e}})${e}`;
}

export function serializeNewQuestAssignmentLua(opts: NewQuestAssignmentLuaInput): string {
  const e = opts.lineEnd;
  const branchLines: string[] = [];

  if (opts.startedOnLua && opts.startedOnLua.trim() !== "{}" && opts.startedOnLua.trim() !== "") {
    branchLines.push(`\tStartedOn = ${opts.startedOnLua},`);
  }
  if (opts.progressOnLua && opts.progressOnLua.trim() !== "{}" && opts.progressOnLua.trim() !== "") {
    branchLines.push(`\tProgressOn = ${opts.progressOnLua},`);
  }

  const pqLines: string[] = [];
  pqLines.push(`\t\tTitle = { TextToken = ${quoteLuaString(opts.titleToken.trim())} },`);

  const stageBlocks: string[] = [];
  for (const s of opts.stages) {
    const lines: string[] = [];
    if (s.hintPresent && s.hintToken.trim()) {
      lines.push(`\t\t\t\tHint = { TextToken = ${quoteLuaString(s.hintToken.trim())}, NumParams = ${s.numParams} },`);
    }
    if (s.iconX !== null && s.iconY !== null) {
      lines.push(`\t\t\t\tQuestIcon = {0, ${s.iconX}, ${s.iconY}},`);
    }
    if (s.marker3d !== null) {
      lines.push(`\t\t\t\tMarker3D = ${s.marker3d},`);
    }
    if (s.flags.length > 0) {
      lines.push(`\t\t\t\tRiseStateFlags = {${s.flags.join(", ")}},`);
    }
    if (!s.isFirst && s.progressOnLua && s.progressOnLua.trim() !== "{}" && s.progressOnLua.trim() !== "") {
      lines.push(`\t\t\t\tProgressOn = ${s.progressOnLua},`);
    }
    if (s.replicas.length > 0) {
      const repLines = s.replicas.map(
        (r) =>
          `\t\t\t\t\t{ TextToken = ${quoteLuaString(r.token.trim())}, PortraitIcon = {${r.set}, ${r.x}, ${r.y}} },`,
      );
      lines.push(`\t\t\t\tDialogue = {${e}${repLines.join(e)}${e}\t\t\t\t},`);
    }
    if (lines.length === 0) {
      stageBlocks.push(`\t\t\t{},`);
    } else {
      stageBlocks.push(`\t\t\t{${e}${lines.join(e)}${e}\t\t\t},`);
    }
  }
  if (stageBlocks.length > 0) {
    pqLines.push(`\t\tStages = {${e}${stageBlocks.join(e)}${e}\t\t},`);
  } else {
    pqLines.push(`\t\tStages = {},`);
  }

  branchLines.push(`\tPlayerQuest = {${e}${pqLines.join(e)}${e}\t},`);

  return `GameProgress[${quoteLuaString(opts.id)}] = TGameProgressBranch:New({${e}${branchLines.join(e)}${e}})`;
}

export type NormalizedNewQuestPath =
  | { ok: true; relPath: string; dirRel: string; baseName: string; prefixNum: number }
  | { ok: false; error: string };

export function normalizeNewQuestRelativeFile(input: string): NormalizedNewQuestPath {
  let s = input.trim().replace(/\\/g, "/");
  while (s.startsWith("./")) s = s.slice(2);
  s = s.replace(/^\/+/, "");
  if (s.toLowerCase().startsWith("lua/200_gameprogress/")) {
    s = s.slice("lua/200_gameprogress/".length);
  }
  if (!s) {
    return { ok: false, error: "Enter a file name for the new quest file" };
  }
  if (s.includes(":") || s.includes("\0")) {
    return { ok: false, error: "File name must not contain ':' or invalid characters" };
  }
  const segments = s.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    return { ok: false, error: "File path must not contain empty or '..' folder segments" };
  }
  const baseName = segments[segments.length - 1];
  if (!/\.lua$/i.test(baseName)) {
    return { ok: false, error: "File name must end with .lua" };
  }
  const m = baseName.match(/^(\d+)_(.+)\.lua$/i);
  if (!m) {
    return {
      ok: false,
      error: "File name must start with a numeric prefix followed by '_' (e.g. 221_NewQuest.lua) so the game loads it",
    };
  }
  for (const seg of segments.slice(0, -1)) {
    if (!/^\d+_/.test(seg)) {
      return {
        ok: false,
        error: `Folder '${seg}' must start with digits and '_' (like 10_Intro) so the game loads scripts inside it`,
      };
    }
  }
  const dirRel = segments.slice(0, -1).join("/");
  const relPath = "Lua/200_GameProgress/" + segments.join("/");
  return { ok: true, relPath, dirRel, baseName, prefixNum: Number(m[1]) };
}

export function suggestNewQuestRelativeFile(
  questName: string,
  existingPaths: readonly string[],
  defaultDirRel: string,
): string {
  const cleanDir = defaultDirRel.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  let maxN = 0;
  for (const p of existingPaths) {
    const norm = p.replace(/\\/g, "/");
    const idx = norm.lastIndexOf("/");
    const dir = idx >= 0 ? norm.slice(0, idx) : "";
    const targetPrefix = cleanDir ? `Lua/200_GameProgress/${cleanDir}` : "Lua/200_GameProgress";
    if (dir !== targetPrefix) continue;
    const base = norm.slice(idx + 1);
    const m = base.match(/^(\d+)_/);
    if (m) maxN = Math.max(maxN, Number(m[1]));
  }
  const nextN = maxN > 0 ? maxN + 1 : 1;
  const tail = (questName.split(".").pop() ?? questName).replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  const label = tail || "Quest";
  return cleanDir ? `${cleanDir}/${nextN}_${label}.lua` : `${nextN}_${label}.lua`;
}
