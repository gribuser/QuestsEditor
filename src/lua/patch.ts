import type { SourceSpan, TextPatch } from "./types";

export function spanOf(node: unknown): SourceSpan {
  const range = (node as { range?: [number, number] }).range;
  if (!range) {
    throw new Error("AST node is missing range; parse with ranges: true");
  }
  return { start: range[0], end: range[1] };
}

export function replaceRange(range: [number, number], text: string): TextPatch {
  return { span: { start: range[0], end: range[1] }, text };
}

export function applyPatches(source: string, patches: readonly TextPatch[]): string {
  if (patches.length === 0) {
    return source;
  }
  const sorted = [...patches].sort((a, b) => a.span.start - b.span.start || a.span.end - b.span.end);
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i];
    if (p.span.start < 0 || p.span.end < p.span.start || p.span.end > source.length) {
      throw new Error(`Invalid patch span [${p.span.start}, ${p.span.end})`);
    }
    if (i > 0 && p.span.start < sorted[i - 1].span.end) {
      throw new Error(
        `Overlapping patches: [${sorted[i - 1].span.start}, ${sorted[i - 1].span.end}) and [${p.span.start}, ${p.span.end})`,
      );
    }
    if (i > 0 && p.span.start === p.span.end && sorted[i - 1].span.start === p.span.start) {
      throw new Error(`Duplicate insertions at offset ${p.span.start}`);
    }
  }

  let out = source;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    out = out.slice(0, p.span.start) + p.text + out.slice(p.span.end);
  }
  return out;
}

export function quoteLuaString(value: string): string {
  return '"' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r/g, "\\r").replace(/\n/g, "\\n") + '"';
}
