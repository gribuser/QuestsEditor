export interface CsvRowSpan {
  rowSpan: { start: number; end: number };
  keySpan: { start: number; end: number } | null;
  valueSpan: { start: number; end: number } | null;
  key: string;
  value: string;
  quoted: boolean;
}

interface ParsedRow {
  fields: string[];
  spans: Array<{ start: number; end: number }>;
  rowStart: number;
  rowEnd: number;
}

export function parseCsvRowSpans(text: string): CsvRowSpan[] {
  const bomLength = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const src = text.slice(bomLength);
  const rows: ParsedRow[] = [];

  let i = 0;
  while (i < src.length) {
    if (src[i] === "\r" || src[i] === "\n") {
      i++;
      continue;
    }

    const rowStart = i + bomLength;
    const fields: string[] = [];
    const spans: Array<{ start: number; end: number }> = [];
    let rowEnd = i;

    while (true) {
      const fieldStart = i;
      let value = "";

      if (src[i] === '"') {
        i++;
        while (i < src.length) {
          if (src[i] === '"') {
            if (src[i + 1] === '"') {
              value += '"';
              i += 2;
            } else {
              i++;
              break;
            }
          } else {
            value += src[i++];
          }
        }
        while (i < src.length && src[i] !== "," && src[i] !== "\r" && src[i] !== "\n") {
          i++;
        }
      } else {
        while (i < src.length && src[i] !== "," && src[i] !== "\r" && src[i] !== "\n") {
          value += src[i++];
        }
      }

      fields.push(value);
      spans.push({ start: fieldStart + bomLength, end: i + bomLength });
      rowEnd = i;

      if (src[i] === ",") {
        i++;
        if (i >= src.length || src[i] === "\r" || src[i] === "\n") {
          fields.push("");
          spans.push({ start: i + bomLength, end: i + bomLength });
        }
        continue;
      }

      while (i < src.length && src[i] !== "\n") {
        i++;
      }
      if (src[i] === "\n") {
        i++;
      }
      break;
    }

    rows.push({ fields, spans, rowStart, rowEnd });
  }

  return rows
    .filter((r) => r.fields.some((f) => f.trim() !== ""))
    .map((r) => ({
      rowSpan: { start: r.rowStart, end: r.rowEnd },
      keySpan: r.spans[0] ?? null,
      valueSpan: r.spans[1] ?? null,
      key: (r.fields[0] ?? "").trim(),
      value: r.fields[1] ?? "",
      quoted: r.spans[1] ? src[r.spans[1].start - bomLength] === '"' : false,
    }));
}

export function serializeCsvField(value: string, quoted: boolean): string {
  if (!quoted && !/[",\r\n]/.test(value)) {
    return value;
  }
  return '"' + value.replace(/"/g, '""') + '"';
}

import { toFileNewlines } from "./textNewlines";

export function buildCsvPatches(
  csvText: string,
  overrides: ReadonlyMap<string, string>,
  originalTexts: ReadonlyMap<string, string>,
  anchorsByToken?: ReadonlyMap<string, string[]>,
): import("../lua/types").TextPatch[] {
  const patches: import("../lua/types").TextPatch[] = [];
  const rows = parseCsvRowSpans(csvText).filter((r) => r.key.toLowerCase() !== "key");
  const rowByKey = new Map(rows.map((r) => [r.key, r]));
  const eol = csvText.includes("\r\n") ? "\r\n" : "\n";
  const insertsByPos = new Map<number, string[]>();

  const fallbackPos = rows.length > 0 ? rows[rows.length - 1].rowSpan.end : csvText.length;

  for (const [token, newValue] of overrides) {
    if (originalTexts.get(token) === newValue) {
      continue;
    }
    const fileValue = toFileNewlines(newValue);
    const row = rowByKey.get(token);
    if (row && row.valueSpan) {
      patches.push({ span: row.valueSpan, text: serializeCsvField(fileValue, row.quoted) });
      continue;
    }

    let pos = fallbackPos;
    const candidates = anchorsByToken?.get(token);
    if (candidates) {
      for (const anchor of candidates) {
        const ar = rowByKey.get(anchor);
        if (ar) {
          pos = ar.rowSpan.end;
          break;
        }
      }
    }
    const group = insertsByPos.get(pos) ?? [];
    group.push(`${token},${serializeCsvField(fileValue, true)}`);
    insertsByPos.set(pos, group);
  }

  for (const [pos, lines] of insertsByPos) {
    if (rows.length === 0 && pos === csvText.length) {
      const prefix = csvText.endsWith("\n") || csvText.length === 0 ? "" : eol;
      patches.push({ span: { start: pos, end: pos }, text: prefix + lines.join(eol) });
    } else {
      patches.push({ span: { start: pos, end: pos }, text: eol + lines.join(eol) });
    }
  }

  return patches;
}

export function parseNarrativeCsv(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const row of parseCsvRowSpans(text)) {
    if (row.key.toLowerCase() === "key") {
      continue;
    }
    map.set(row.key, row.value);
  }
  return map;
}
