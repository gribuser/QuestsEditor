import type { SourceSpan } from "../lua/types";
import { normalizeEditorText, toFileNewlines } from "../data/textNewlines";

export interface PoEntry {
  token: string;
  context: string;
  msgstrSpan: SourceSpan;
  msgstr: string;
  blockSpan: SourceSpan;
}

export interface ParsedPoFile {
  entries: Map<string, PoEntry>;
  lastNarrativeInsertPos: number;
}

function decodeToken(raw: string): string {
  const inner = raw.slice(1, -1);
  let out = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const esc = inner[++i];
    if (esc === undefined) break;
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
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 2;
        } else {
          out += "\\x";
        }
        break;
      }
      default:
        if (esc >= "0" && esc <= "7") {
          let digits = esc;
          while (digits.length < 3 && i + 1 < inner.length && inner[i + 1] >= "0" && inner[i + 1] <= "7") {
            digits += inner[++i];
          }
          out += String.fromCharCode(parseInt(digits, 8));
        } else {
          out += esc;
        }
    }
  }
  return out;
}

function parseLiteralAt(text: string, quotePos: number): { value: string; end: number } {
  let i = quotePos + 1;
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === '"') {
      const raw = text.slice(quotePos, i + 1);
      return { value: decodeToken(raw), end: i + 1 };
    }
    i++;
  }
  throw new Error(`Unterminated string literal in .po at offset ${quotePos}`);
}

interface StringSequence {
  value: string;
  span: SourceSpan;
}

function parseStringSequence(text: string, afterKeywordPos: number, lineEnd: number): StringSequence | null {
  let firstQuote = afterKeywordPos;
  while (firstQuote < lineEnd && (text[firstQuote] === " " || text[firstQuote] === "\t")) {
    firstQuote++;
  }
  if (text[firstQuote] !== '"') {
    return null;
  }

  let cur = firstQuote;
  let value = "";
  let lastEnd = firstQuote;
  while (true) {
    const lit = parseLiteralAt(text, cur);
    value += lit.value;
    lastEnd = lit.end;
    let next = lit.end;
    while (next < text.length && (text[next] === " " || text[next] === "\t" || text[next] === "\r" || text[next] === "\n")) {
      next++;
    }
    if (text[next] === '"') {
      cur = next;
      continue;
    }
    break;
  }
  return { value, span: { start: firstQuote, end: lastEnd } };
}

export function parsePoFile(text: string): ParsedPoFile {
  const lines: Array<{ start: number; end: number; text: string }> = [];
  let pos = 0;
  while (pos < text.length) {
    const nl = text.indexOf("\n", pos);
    if (nl === -1) {
      lines.push({ start: pos, end: text.length, text: text.slice(pos) });
      pos = text.length;
    } else {
      let end = nl;
      if (end > pos && text[end - 1] === "\r") {
        end--;
      }
      lines.push({ start: pos, end, text: text.slice(pos, end) });
      pos = nl + 1;
    }
  }
  if (text.length === 0) {
    return { entries: new Map(), lastNarrativeInsertPos: 0 };
  }

  const entries = new Map<string, PoEntry>();
  let lastNarrativeInsertPos = -1;
  let i = 0;

  while (i < lines.length) {
    if (lines[i].text.trim() === "") {
      i++;
      continue;
    }
    const blockStart = lines[i].start;
    let blockEnd = lines[i].end;
    let contextSeq: StringSequence | null = null;
    let msgstrSeq: StringSequence | null = null;
    let lastContentLineEndWithNewline = blockEnd;

    while (i < lines.length && lines[i].text.trim() !== "") {
      const ln = lines[i];
      const t = ln.text;
      const trimmed = t.trimStart();
      const lineOffsetInTrim = ln.text.indexOf(trimmed);
      blockEnd = ln.end;

      const afterNl = i + 1 < lines.length ? lines[i + 1].start : text.length;
      lastContentLineEndWithNewline = afterNl;

      if (trimmed.startsWith("msgctxt") && (trimmed[7] === " " || trimmed[7] === "\t")) {
        contextSeq = parseStringSequence(text, ln.start + lineOffsetInTrim + 7, ln.end);
      } else if (trimmed.startsWith("msgstr") && (trimmed[6] === " " || trimmed[6] === "\t")) {
        msgstrSeq = parseStringSequence(text, ln.start + lineOffsetInTrim + 6, ln.end);
      }

      i++;
    }

    if (contextSeq && msgstrSeq && contextSeq.value.startsWith("NarrativeDialogs,")) {
      const token = contextSeq.value.slice("NarrativeDialogs,".length);
      const entry: PoEntry = {
        token,
        context: contextSeq.value,
        msgstrSpan: msgstrSeq.span,
        msgstr: msgstrSeq.value,
        blockSpan: { start: blockStart, end: blockEnd },
      };
      entries.set(token, entry);
      if (lastNarrativeInsertPos < lastContentLineEndWithNewline) {
        lastNarrativeInsertPos = lastContentLineEndWithNewline;
      }
    }
  }

  return { entries, lastNarrativeInsertPos };
}

export function encodePoStringValue(value: string): string {
  return (
    '"' +
    toFileNewlines(value)
      .replace(/"/g, '\\"')
      .replace(/\t/g, "\\t") +
    '"'
  );
}

export function buildPoEntryBlock(token: string, enText: string, translatedText: string, lineEnd = "\n"): string {
  return [
    `#. Key:\t${token}`,
    `#. SourceLocation:\tLocalization/NarrativeDialogs.csv`,
    `#: Localization/NarrativeDialogs.csv`,
    `msgctxt ${encodePoStringValue("NarrativeDialogs," + token)}`,
    `msgid ${encodePoStringValue(enText)}`,
    `msgstr ${encodePoStringValue(translatedText)}`,
  ].join(lineEnd);
}

export interface PoTextPatch {
  span: SourceSpan;
  text: string;
}

export function buildPoPatches(
  poText: string,
  parsed: ParsedPoFile,
  desiredByToken: ReadonlyMap<string, string>,
  enTextForToken: (token: string) => string,
  lineEnd: string,
): PoTextPatch[] {
  const patches: PoTextPatch[] = [];
  const newBlocks: string[] = [];

  for (const [token, desired] of desiredByToken) {
    const entry = parsed.entries.get(token);
    if (entry) {
      if (normalizeEditorText(entry.msgstr) !== normalizeEditorText(desired)) {
        patches.push({ span: entry.msgstrSpan, text: encodePoStringValue(desired) });
      }
    } else if (desired !== "") {
      newBlocks.push(buildPoEntryBlock(token, enTextForToken(token), desired, lineEnd));
    }
  }

  if (newBlocks.length > 0) {
    const blocksText = newBlocks.join(lineEnd + lineEnd);
    if (parsed.lastNarrativeInsertPos > 0) {
      const pos = parsed.lastNarrativeInsertPos;
      const hasFollowingContent = pos < poText.length;
      const suffix = hasFollowingContent ? lineEnd + lineEnd : lineEnd;
      patches.push({ span: { start: pos, end: pos }, text: lineEnd + blocksText + suffix });
    } else {
      const pos = poText.length;
      const leading = pos === 0 ? "" : lineEnd + lineEnd;
      patches.push({ span: { start: pos, end: pos }, text: leading + blocksText + lineEnd });
    }
  }

  return patches;
}

import type { LoadedFile } from "../lua/types";

export interface PoLanguageSource {
  lang: string;
  label: string;
  file: LoadedFile;
  parsed: ParsedPoFile;
}
