import type { DecodedLuaFile } from "./types";

export function decodeLuaFile(path: string, bytes: Uint8Array): DecodedLuaFile {
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const body = hasBom ? bytes.subarray(3) : bytes;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    return { path, text, encoding: "utf-8", hasBom };
  } catch {
    const text = new TextDecoder("windows-1251").decode(body);
    return { path, text, encoding: "cp1251", hasBom };
  }
}

let cp1251Reverse: Map<string, number> | null = null;

function getCp1251Reverse(): Map<string, number> {
  if (!cp1251Reverse) {
    const map = new Map<string, number>();
    const decoder = new TextDecoder("windows-1251");
    for (let byte = 0x00; byte <= 0xff; byte++) {
      const ch = decoder.decode(new Uint8Array([byte]));
      if (ch !== "\uFFFD") {
        map.set(ch, byte);
      } else {
        map.set("\uFFFD", byte);
      }
    }
    cp1251Reverse = map;
  }
  return cp1251Reverse;
}

export function encodeLuaFile(file: DecodedLuaFile): Uint8Array {
  let body: Uint8Array;
  if (file.encoding === "utf-8") {
    body = new TextEncoder().encode(file.text);
  } else {
    const reverse = getCp1251Reverse();
    const out = new Uint8Array(file.text.length);
    let n = 0;
    for (const ch of file.text) {
      const code = reverse.get(ch);
      if (code === undefined) {
        throw new Error(`Character ${JSON.stringify(ch)} cannot be encoded in CP1251`);
      }
      out[n++] = code;
    }
    body = out.subarray(0, n);
  }
  if (!file.hasBom) {
    return body;
  }
  const withBom = new Uint8Array(body.length + 3);
  withBom.set([0xef, 0xbb, 0xbf], 0);
  withBom.set(body, 3);
  return withBom;
}
