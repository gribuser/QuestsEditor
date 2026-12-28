export interface SourceSpan {
  start: number;
  end: number;
}

export interface TextPatch {
  span: SourceSpan;
  text: string;
}

export interface TableContainerInfo {
  span: SourceSpan;
  fieldCount: number;
  fieldSpans: SourceSpan[];
  lastFieldSpan: SourceSpan | null;
  hasTrailingComma: boolean;
  fieldIndent: string;
  closeIndent: string;
  isMultiline: boolean;
}

export interface StartedOnLink {
  target: string;
  expectedStates: number[];
  statesSource: string;
  entrySpan: SourceSpan;
  targetSpan: SourceSpan;
  statesSpan: SourceSpan;
}

export interface QuestHintInfo {
  fieldSpan: SourceSpan;
  token: string | null;
  tokenSpan: SourceSpan | null;
  numParams: number | null;
  numParamsSpan: SourceSpan | null;
  hintTable: TableContainerInfo;
}

export interface QuestDialogueEntryInfo {
  fieldSpan: SourceSpan;
  token: string | null;
  tokenSpan: SourceSpan | null;
  portraitSource: string | null;
  portraitZ: { value: number; span: SourceSpan } | null;
}

export interface QuestStageInfo {
  index: number;
  table: TableContainerInfo;
  hint: QuestHintInfo | null;
  dialogue: QuestDialogueEntryInfo[] | null;
  dialogueTable: TableContainerInfo | null;
  marker3d: { value: number; valueSpan: SourceSpan; fieldSpan: SourceSpan } | null;
  questIcon: {
    x: number | null;
    y: number | null;
    fieldSpan: SourceSpan;
    xSpan: SourceSpan;
    ySpan: SourceSpan;
    valueSpan: SourceSpan;
  } | null;
  riseStateFlags: { values: number[]; tableSpan: SourceSpan; fieldSpan: SourceSpan } | null;
}

export interface QuestDefinition {
  id: string;
  name: string;
  titleToken: string | null;
  titleTokenSpan: SourceSpan | null;
  hasPlayerQuest: boolean;
  stagesTable: TableContainerInfo | null;
  stages: QuestStageInfo[];
  startedOnGameProgress: StartedOnLink[];
  sourcePath: string;
  assignmentSpan: SourceSpan;
  keySpan: SourceSpan;
  branchTableSpan: SourceSpan;
}

export interface DecodedLuaFile {
  path: string;
  text: string;
  encoding: "utf-8" | "cp1251";
  hasBom: boolean;
}

export interface LoadedFile extends DecodedLuaFile {
  absPath: string;
  hash: string;
}
