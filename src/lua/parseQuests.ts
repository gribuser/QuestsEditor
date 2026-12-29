import * as luaparseModule from "luaparse";
import type {
  AssignmentStatement,
  Expression,
  MemberExpression,
  NumericLiteral,
  TableConstructorExpression,
  TableKey,
  TableKeyString,
  UnaryExpression,
} from "luaparse";
import { cjsDefault } from "../lib/cjsInterop";
import { spanOf } from "./patch";
import type {
  DecodedLuaFile,
  QuestDefinition,
  QuestDialogueEntryInfo,
  QuestHintInfo,
  QuestStageInfo,
  QuestTriggerInfo,
  SourceSpan,
  StartedOnLink,
  TableContainerInfo,
  TriggerSectionInfo,
} from "./types";

const { parse } = cjsDefault(luaparseModule);

type TableField = TableKey | TableKeyString | { type: "TableValue"; value: Expression };

function isTableExpr(expr: Expression | undefined): expr is TableConstructorExpression {
  return expr?.type === "TableConstructorExpression";
}

function unwrapBranchTable(expr: Expression): TableConstructorExpression | null {
  if (isTableExpr(expr)) {
    return expr;
  }
  if (expr.type === "CallExpression") {
    const arg = expr.arguments[0];
    if (isTableExpr(arg)) {
      return arg;
    }
  }
  return null;
}

function lineStartAt(text: string, pos: number): number {
  const idx = text.lastIndexOf("\n", pos - 1);
  return idx === -1 ? 0 : idx + 1;
}

export function makeTableInfo(table: TableConstructorExpression, text: string): TableContainerInfo {
  const span = spanOf(table);
  const raw = text.slice(span.start, span.end);
  const isMultiline = raw.includes("\n");
  const lastField = table.fields.length > 0 ? table.fields[table.fields.length - 1] : null;
  const lastFieldSpan = lastField ? spanOf(lastField) : null;

  const beforeClose = lastFieldSpan ? text.slice(lastFieldSpan.end, span.end - 1) : "";
  const hasTrailingComma = beforeClose.includes(",");

  let closeIndent = "";
  const lineStart = lineStartAt(text, span.end - 1);
  if (lineStart <= span.end - 1) {
    const prefix = text.slice(lineStart, span.end - 1);
    if (/^[\t ]*$/.test(prefix)) {
      closeIndent = prefix;
    }
  }

  let fieldIndent = closeIndent + "\t";
  if (table.fields.length > 0) {
    const firstStart = spanOf(table.fields[0]).start;
    const firstLineStart = lineStartAt(text, firstStart);
    const prefix = text.slice(firstLineStart, firstStart);
    if (/^[\t ]*$/.test(prefix)) {
      fieldIndent = prefix;
    }
  }

  return {
    span,
    fieldCount: table.fields.length,
    fieldSpans: table.fields.map((f) => spanOf(f)),
    lastFieldSpan,
    hasTrailingComma,
    fieldIndent,
    closeIndent,
    isMultiline,
  };
}

function memberChain(expr: Expression): string | null {
  if (expr.type === "Identifier") {
    return (expr as { name: string }).name;
  }
  if (expr.type === "MemberExpression") {
    const m = expr as MemberExpression;
    const base = memberChain(m.base);
    return base ? `${base}.${m.identifier.name}` : m.identifier.name;
  }
  return null;
}

export function stringLiteralValue(expr: Expression): string | null {
  if (expr.type !== "StringLiteral") {
    return null;
  }
  const raw = (expr as { raw: string }).raw;
  const quote = raw[0];
  if ((quote !== '"' && quote !== "'") || raw[raw.length - 1] !== quote) {
    return null;
  }
  const inner = raw.slice(1, -1);
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const esc = inner[++i];
    if (esc === undefined) {
      break;
    }
    switch (esc) {
      case "a": out += "\x07"; break;
      case "b": out += "\b"; break;
      case "f": out += "\f"; break;
      case "n": out += "\n"; break;
      case "r": out += "\r"; break;
      case "t": out += "\t"; break;
      case "v": out += "\v"; break;
      case "x": {
        const hex = inner.slice(i + 1, i + 3);
        out += String.fromCharCode(parseInt(hex, 16));
        i += 2;
        break;
      }
      case "z": {
        while (i + 1 < inner.length && /\s/.test(inner[i + 1])) {
          i++;
        }
        break;
      }
      default:
        if (esc >= "0" && esc <= "9") {
          let digits = esc;
          while (digits.length < 3 && i + 1 < inner.length && inner[i + 1] >= "0" && inner[i + 1] <= "9") {
            digits += inner[++i];
          }
          out += String.fromCharCode(parseInt(digits, 10));
        } else {
          out += esc;
        }
    }
  }
  return out;
}

function numericValue(expr: Expression): number | null {
  if (expr.type === "NumericLiteral") {
    return (expr as NumericLiteral).value;
  }
  if (expr.type === "UnaryExpression") {
    const u = expr as UnaryExpression;
    if (u.operator === "-" && u.argument.type === "NumericLiteral") {
      return -(u.argument as NumericLiteral).value;
    }
  }
  return null;
}

function isGameProgressEventKey(expr: Expression): boolean {
  const chain = memberChain(expr);
  if (chain === "P2PDOM.GameProgressEvents.GameProgress" || chain === "GameProgressEvents.GameProgress") {
    return true;
  }
  return stringLiteralValue(expr) === "GameProgress";
}

function findNamedField(table: TableConstructorExpression, name: string): TableField | null {
  for (const field of table.fields) {
    if (field.type === "TableKeyString" && (field as TableKeyString).key.name === name) {
      return field as TableField;
    }
  }
  return null;
}

function findGameProgressTriggerTable(triggers: TableConstructorExpression): TableConstructorExpression | null {
  for (const field of triggers.fields) {
    if (field.type === "TableKey" && isGameProgressEventKey((field as TableKey).key)) {
      const value = (field as TableKey).value;
      return isTableExpr(value) ? value : null;
    }
  }
  return null;
}

function extractStartedOnLinks(branchTable: TableConstructorExpression, text: string): StartedOnLink[] {
  const startedOnField = findNamedField(branchTable, "StartedOn");
  if (!startedOnField || !isTableExpr(startedOnField.value)) {
    return [];
  }
  const triggersField = findNamedField(startedOnField.value, "Triggers");
  if (!triggersField || !isTableExpr(triggersField.value)) {
    return [];
  }
  const gpTable = findGameProgressTriggerTable(triggersField.value);
  if (!gpTable) {
    return [];
  }

  const links: StartedOnLink[] = [];
  for (const field of gpTable.fields) {
    let target: string | null = null;
    let targetNode: unknown = null;
    let valueExpr: Expression | null = null;

    if (field.type === "TableKey") {
      const f = field as TableKey;
      const keyValue = stringLiteralValue(f.key);
      if (keyValue !== null) {
        target = keyValue;
        targetNode = f.key;
        valueExpr = f.value;
      }
    } else if (field.type === "TableKeyString") {
      const f = field as TableKeyString;
      target = f.key.name;
      targetNode = f.key;
      valueExpr = f.value;
    }

    if (!target || !valueExpr) {
      continue;
    }

    const expectedStates: number[] = [];
    if (isTableExpr(valueExpr)) {
      for (const entry of valueExpr.fields) {
        if (entry.type === "TableValue") {
          const n = numericValue((entry as { value: Expression }).value);
          if (n !== null) {
            expectedStates.push(n);
          }
        }
      }
    }

    const valueSpan = spanOf(valueExpr);
    links.push({
      target,
      expectedStates,
      statesSource: text.slice(valueSpan.start, valueSpan.end).trim(),
      entrySpan: spanOf(field),
      targetSpan: spanOf(targetNode),
      statesSpan: valueSpan,
    });
  }
  return links;
}

function extractHint(hintTable: TableConstructorExpression, text: string, fieldSpan: SourceSpan): QuestHintInfo {
  const tokenField = findNamedField(hintTable, "TextToken");
  const tokenValue = tokenField ? stringLiteralValue(tokenField.value) : null;
  const numField = findNamedField(hintTable, "NumParams");
  return {
    fieldSpan,
    token: tokenValue,
    tokenSpan: tokenField && tokenValue !== null ? spanOf(tokenField.value) : null,
    numParams: numField && numField.value ? numericValue(numField.value) : null,
    numParamsSpan:
      numField && numField.value && numericValue(numField.value) !== null
        ? spanOf(numField.value)
        : null,
    hintTable: makeTableInfo(hintTable, text),
  };
}

function extractDialogue(table: TableConstructorExpression, text: string): QuestDialogueEntryInfo[] {
  const entries: QuestDialogueEntryInfo[] = [];
  for (const field of table.fields) {
    if (field.type !== "TableValue") {
      continue;
    }
    const item = (field as { value: Expression }).value;
    if (!isTableExpr(item)) {
      continue;
    }
    const tokenField = findNamedField(item, "TextToken");
    const portraitField = findNamedField(item, "PortraitIcon");
    const portraitSpan = portraitField ? spanOf(portraitField.value) : null;

    let portraitIconset: { value: number; span: SourceSpan } | null = null;
    let portraitX: { value: number; span: SourceSpan } | null = null;
    let portraitZ: { value: number; span: SourceSpan } | null = null;
    if (portraitField && isTableExpr(portraitField.value)) {
      const values = portraitField.value.fields.filter((f) => f.type === "TableValue");
      if (values.length >= 3) {
        const sNode = (values[0] as { value: Expression }).value;
        const xNode = (values[1] as { value: Expression }).value;
        const zNode = (values[2] as { value: Expression }).value;
        const sVal = numericValue(sNode);
        const xVal = numericValue(xNode);
        const zVal = numericValue(zNode);
        if (sVal !== null) portraitIconset = { value: sVal, span: spanOf(sNode) };
        if (xVal !== null) portraitX = { value: xVal, span: spanOf(xNode) };
        if (zVal !== null) portraitZ = { value: zVal, span: spanOf(zNode) };
      }
    }

    entries.push({
      fieldSpan: spanOf(field),
      token: tokenField ? stringLiteralValue(tokenField.value) : null,
      tokenSpan: tokenField ? spanOf(tokenField.value) : null,
      portraitSource: portraitSpan
        ? text.slice(portraitSpan.start, portraitSpan.end).replace(/\s+/g, " ")
        : null,
      portraitZ,
      portraitIconset,
      portraitX,
      portraitValueSpan: portraitSpan,
      itemTable: makeTableInfo(item, text),
    });
  }
  return entries;
}

function extractStages(playerQuest: TableConstructorExpression, text: string): QuestStageInfo[] {
  const stagesField = findNamedField(playerQuest, "Stages");
  if (!stagesField || !isTableExpr(stagesField.value)) {
    return [];
  }
  const stages: QuestStageInfo[] = [];
  let index = 0;

  for (const field of stagesField.value.fields) {
    if (field.type !== "TableValue") {
      continue;
    }
    const stageExpr = (field as { value: Expression }).value;
    if (!isTableExpr(stageExpr)) {
      continue;
    }

    const hintField = findNamedField(stageExpr, "Hint");
    const dialogueField = findNamedField(stageExpr, "Dialogue");
    const markerField = findNamedField(stageExpr, "Marker3D");
    const iconField = findNamedField(stageExpr, "QuestIcon");
    const flagsField = findNamedField(stageExpr, "RiseStateFlags");

    let questIcon: QuestStageInfo["questIcon"] = null;
    if (iconField && isTableExpr(iconField.value)) {
      const values = iconField.value.fields.filter((f) => f.type === "TableValue");
      if (values.length >= 3) {
        const xNode = (values[1] as { value: Expression }).value;
        const yNode = (values[2] as { value: Expression }).value;
        const vx = numericValue(xNode);
        const vy = numericValue(yNode);
        if (vx !== null && vy !== null) {
          questIcon = {
            x: vx,
            y: vy,
            fieldSpan: spanOf(iconField),
            xSpan: spanOf(xNode),
            ySpan: spanOf(yNode),
            valueSpan: spanOf(iconField.value),
          };
        }
      }
    }

    let riseStateFlags: QuestStageInfo["riseStateFlags"] = null;
    if (flagsField && isTableExpr(flagsField.value)) {
      const values: number[] = [];
      let allNumeric = true;
      for (const entry of flagsField.value.fields) {
        if (entry.type !== "TableValue") {
          allNumeric = false;
          break;
        }
        const n = numericValue((entry as { value: Expression }).value);
        if (n === null) {
          allNumeric = false;
          break;
        }
        values.push(n);
      }
      if (allNumeric) {
        riseStateFlags = {
          values,
          tableSpan: spanOf(flagsField.value),
          fieldSpan: spanOf(flagsField),
        };
      }
    }

    const markerValue = markerField ? numericValue(markerField.value) : null;

    stages.push({
      index,
      table: makeTableInfo(stageExpr, text),
      hint: hintField && isTableExpr(hintField.value) ? extractHint(hintField.value, text, spanOf(hintField)) : null,
      progressOnSection: extractTriggerSection(stageExpr, "ProgressOn", text),
      dialogue: dialogueField && isTableExpr(dialogueField.value) ? extractDialogue(dialogueField.value, text) : null,
      dialogueTable: dialogueField && isTableExpr(dialogueField.value) ? makeTableInfo(dialogueField.value, text) : null,
      marker3d:
        markerField && markerValue !== null
          ? { value: markerValue, valueSpan: spanOf(markerField.value), fieldSpan: spanOf(markerField) }
          : null,
      questIcon,
      riseStateFlags,
    });
    index++;
  }

  return stages;
}

function extractTriggerListFromTable(
  triggersExpr: TableConstructorExpression,
  section: "StartedOn" | "ProgressOn",
  text: string,
): QuestTriggerInfo[] {
  const out: QuestTriggerInfo[] = [];
  for (const field of triggersExpr.fields) {
    if (field.type === "TableKey") {
      const f = field as TableKey;
      const chain = memberChain(f.key);
      const strVal = stringLiteralValue(f.key);
      const eventName = chain ? (chain.split(".").pop() ?? chain) : strVal;
      if (!eventName) {
        continue;
      }
      const keySpan = spanOf(f.key);
      out.push({
        section,
        eventName,
        eventKeySource: text.slice(keySpan.start, keySpan.end).trim(),
        entrySpan: spanOf(field),
        keySpan,
        valueSpan: spanOf(f.value),
        valueExpr: f.value,
      });
    } else if (field.type === "TableKeyString") {
      const f = field as TableKeyString;
      const keySpan = spanOf(f.key);
      out.push({
        section,
        eventName: f.key.name,
        eventKeySource: text.slice(keySpan.start, keySpan.end).trim(),
        entrySpan: spanOf(field),
        keySpan,
        valueSpan: spanOf(f.value),
        valueExpr: f.value,
      });
    }
  }
  return out;
}

function extractTriggerSection(
  branchTable: TableConstructorExpression,
  section: "StartedOn" | "ProgressOn",
  text: string,
): TriggerSectionInfo {
  const sectionField = findNamedField(branchTable, section);
  const sectionExpr = sectionField && isTableExpr(sectionField.value) ? sectionField.value : null;
  const sectionTable = sectionExpr ? makeTableInfo(sectionExpr, text) : null;
  const triggersField = sectionExpr ? findNamedField(sectionExpr, "Triggers") : null;
  const triggersExpr = triggersField && isTableExpr(triggersField.value) ? triggersField.value : null;
  const triggersTable = triggersExpr ? makeTableInfo(triggersExpr, text) : null;

  const delayField = sectionExpr ? findNamedField(sectionExpr, "Delay") : null;
  const delaySpan = delayField ? spanOf(delayField.value) : null;
  const cmeField = sectionExpr ? findNamedField(sectionExpr, "CheckModeAND") : null;
  const cmeSpan = cmeField ? spanOf(cmeField.value) : null;

  return {
    section,
    sectionTable,
    triggersTable,
    triggers: triggersExpr ? extractTriggerListFromTable(triggersExpr, section, text) : [],
    hasDelay: !!(delayField && delaySpan),
    delayRaw: delaySpan ? text.slice(delaySpan.start, delaySpan.end).trim() : "",
    delayValueSpan: delaySpan,
    delayFieldSpan: delayField ? spanOf(delayField) : null,
    hasCheckModeAnd: !!(cmeField && cmeSpan),
    checkModeAndRaw: cmeSpan ? text.slice(cmeSpan.start, cmeSpan.end).trim() : "",
    checkModeAndValueSpan: cmeSpan,
    checkModeAndFieldSpan: cmeField ? spanOf(cmeField) : null,
  };
}

function buildQuest(
  id: string,
  keyNode: unknown,
  branchExpr: Expression,
  assignmentNode: unknown,
  file: DecodedLuaFile,
): QuestDefinition | null {
  const branchTable = unwrapBranchTable(branchExpr);
  if (!branchTable) {
    return null;
  }
  const title = extractTitleToken(branchTable);
  const playerQuestField = findNamedField(branchTable, "PlayerQuest");
  const hasPlayerQuest = !!(playerQuestField && isTableExpr(playerQuestField.value));
  const playerQuestTable = hasPlayerQuest ? (playerQuestField!.value as TableConstructorExpression) : null;
  const stagesField = playerQuestTable ? findNamedField(playerQuestTable, "Stages") : null;
  const stagesTable =
    stagesField && isTableExpr(stagesField.value) ? makeTableInfo(stagesField.value, file.text) : null;
  const startedOnSec = extractTriggerSection(branchTable, "StartedOn", file.text);
  const progressOnSec = extractTriggerSection(branchTable, "ProgressOn", file.text);

  return {
    id,
    name: id,
    titleToken: title ? title.token : null,
    titleTokenSpan: title ? title.span : null,
    hasPlayerQuest,
    sourceText: file.text,
    branchTableInfo: makeTableInfo(branchTable, file.text),
    stagesTable,
    stages: playerQuestTable ? extractStages(playerQuestTable, file.text) : [],
    triggerSections: {
      StartedOn: startedOnSec,
      ProgressOn: progressOnSec,
    },
    startedOnGameProgress: extractStartedOnLinks(branchTable, file.text),
    startedOnTriggers: startedOnSec.triggers,
    progressOnTriggers: progressOnSec.triggers,
    sourcePath: file.path,
    assignmentSpan: spanOf(assignmentNode),
    keySpan: spanOf(keyNode),
    branchTableSpan: spanOf(branchTable),
  };
}

function extractTitleToken(branchTable: TableConstructorExpression): { token: string; span: SourceSpan } | null {
  const playerQuest = findNamedField(branchTable, "PlayerQuest");
  if (!playerQuest || !isTableExpr(playerQuest.value)) {
    return null;
  }
  const title = findNamedField(playerQuest.value, "Title");
  if (!title || !isTableExpr(title.value)) {
    return null;
  }
  const token = findNamedField(title.value, "TextToken");
  if (!token) {
    return null;
  }
  const tokenValue = stringLiteralValue(token.value);
  if (tokenValue === null) {
    return null;
  }
  return { token: tokenValue, span: spanOf(token.value) };
}

export function extractQuestsFromLua(file: DecodedLuaFile): QuestDefinition[] {
  const chunk = parse(file.text, {
    luaVersion: "5.3",
    locations: true,
    ranges: true,
    comments: true,
  });

  const byId = new Map<string, QuestDefinition>();

  for (const stmt of chunk.body) {
    if (stmt.type !== "AssignmentStatement") {
      continue;
    }
    const assignment = stmt as AssignmentStatement;

    for (let i = 0; i < assignment.variables.length; i++) {
      const variable = assignment.variables[i];
      const init = assignment.init[i];
      if (!init) {
        continue;
      }

      if (variable.type === "IndexExpression") {
        const indexExpr = variable as { base: Expression; index: Expression };
        const id = stringLiteralValue(indexExpr.index);
        if (
          indexExpr.base.type === "Identifier" &&
          (indexExpr.base as { name: string }).name === "GameProgress" &&
          id !== null
        ) {
          const quest = buildQuest(id, indexExpr.index, init, assignment, file);
          if (quest) {
            byId.set(id, quest);
          }
        }
      } else if (variable.type === "Identifier" && (variable as { name: string }).name === "GameProgress") {
        const table = unwrapBranchTable(init);
        if (!table) {
          continue;
        }
        for (const field of table.fields) {
          if (field.type === "TableKeyString") {
            const f = field as TableKeyString;
            const quest = buildQuest(f.key.name, f.key, f.value, assignment, file);
            if (quest) {
              byId.set(quest.id, quest);
            }
          } else if (field.type === "TableKey") {
            const f = field as TableKey;
            const id = stringLiteralValue(f.key);
            if (id !== null) {
              const quest = buildQuest(id, f.key, f.value, assignment, file);
              if (quest) {
                byId.set(id, quest);
              }
            }
          }
        }
      }
    }
  }

  return [...byId.values()];
}
