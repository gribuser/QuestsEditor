export type NewlineEditorElement = HTMLDivElement & {
  value: string;
  rows: number;
  placeholder: string;
};

function lfOnly(s: string): string {
  return s.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

const stripZwsp = (s: string): string => s.split(String.fromCharCode(0x200b)).join("");

export function createNewlineEditor(initialRows = 3): NewlineEditorElement {
  const el = document.createElement("div") as NewlineEditorElement;
  el.className = "details-textarea nl-editor";
  el.setAttribute("contenteditable", "true");
  el.setAttribute("role", "textbox");
  el.setAttribute("aria-multiline", "true");
  el.spellcheck = false;
  el.dataset.lang = "en";

  let currentValue = "";
  let composing = false;
  let skipInternalInput = false;
  let rowCount = initialRows;

  const textLengthOf = (n: Node): number => {
    if (n.nodeType === Node.TEXT_NODE) {
      return stripZwsp(n.nodeValue ?? "").length;
    }
    if (n.nodeType === Node.ELEMENT_NODE) {
      const tag = (n as Element).tagName;
      if ((n as Element).classList.contains("nl-pilcrow")) return 0;
      if (tag === "BR") return 1;
    }
    let sum = 0;
    for (const ch of Array.from(n.childNodes)) sum += textLengthOf(ch);
    return sum;
  };

  const readDomValue = (): string => {
    const read = (n: Node): string => {
      if (n.nodeType === Node.TEXT_NODE) return stripZwsp(n.nodeValue ?? "");
      if (n.nodeType === Node.ELEMENT_NODE) {
        const tag = (n as Element).tagName;
        if ((n as Element).classList.contains("nl-pilcrow")) return "";
        if (tag === "BR") return "\n";
      }
      let out = "";
      for (const ch of Array.from(n.childNodes)) out += read(ch);
      return out;
    };
    return read(el);
  };

  const renderDom = (v: string) => {
    el.textContent = "";
    const lines = v.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) {
        el.appendChild(document.createTextNode(lines[i]));
      }
      if (i < lines.length - 1) {
        const pil = document.createElement("span");
        pil.className = "nl-pilcrow";
        pil.setAttribute("contenteditable", "false");
        pil.textContent = "¶";
        el.appendChild(pil);
        el.appendChild(document.createElement("br"));
      }
    }
    el.appendChild(document.createTextNode(String.fromCharCode(0x200b)));
  };

  const offsetAt = (target: Node, targetOffset: number): number => {
    let pos = 0;
    const visit = (n: Node): number | null => {
      if (n === target) {
        if (n.nodeType === Node.TEXT_NODE) {
          return pos + Math.min(Math.max(0, targetOffset), stripZwsp(n.nodeValue ?? "").length);
        }
        let p = pos;
        const limit = Math.min(Math.max(0, targetOffset), n.childNodes.length);
        for (let i = 0; i < limit; i++) p += textLengthOf(n.childNodes[i]);
        return p;
      }
      if (n.nodeType === Node.TEXT_NODE) {
        pos += textLengthOf(n);
        return null;
      }
      if (n.nodeType === Node.ELEMENT_NODE) {
        if ((n as Element).classList.contains("nl-pilcrow")) return null;
        if ((n as Element).tagName === "BR") {
          pos += 1;
          return null;
        }
      }
      for (const ch of Array.from(n.childNodes)) {
        const r = visit(ch);
        if (r !== null) return r;
      }
      return null;
    };
    const r = visit(el);
    return r !== null ? r : currentValue.length;
  };

  const selectionOffsets = (): [number, number] => {
    try {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || !sel.anchorNode || !sel.focusNode) {
        return [currentValue.length, currentValue.length];
      }
      if (!el.contains(sel.anchorNode) || !el.contains(sel.focusNode)) {
        return [currentValue.length, currentValue.length];
      }
      const a = offsetAt(sel.anchorNode, sel.anchorOffset);
      const b = offsetAt(sel.focusNode, sel.focusOffset);
      return a <= b ? [a, b] : [b, a];
    } catch {
      return [currentValue.length, currentValue.length];
    }
  };

  const setCaret = (targetPos: number) => {
    try {
      const sel = window.getSelection();
      if (!sel) return;
      let remaining = Math.max(0, targetPos);
      let foundNode: Node = el;
      let foundOffset = el.childNodes.length;

      const visit = (n: Node): boolean => {
        if (n.nodeType === Node.TEXT_NODE) {
          const len = stripZwsp(n.nodeValue ?? "").length;
          if (remaining <= len) {
            foundNode = n;
            foundOffset = remaining;
            return true;
          }
          remaining -= len;
          return false;
        }
        if (n.nodeType === Node.ELEMENT_NODE) {
          if ((n as Element).classList.contains("nl-pilcrow")) return false;
          if ((n as Element).tagName === "BR") {
            if (remaining === 0 && n.parentNode) {
              foundNode = n.parentNode;
              foundOffset = Array.from(n.parentNode.childNodes).indexOf(n as ChildNode) + 1;
              return true;
            }
            remaining -= 1;
            return false;
          }
        }
        for (const ch of Array.from(n.childNodes)) {
          if (visit(ch)) return true;
        }
        return false;
      };
      visit(el);
      const range = document.createRange();
      range.setStart(foundNode, foundOffset);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {
      // Selection restore unavailable (e.g. detached node / jsdom edge)
    }
  };

  const domIsCanonical = (): boolean => {
    for (const ch of Array.from(el.childNodes)) {
      if (ch.nodeType === Node.TEXT_NODE) continue;
      if (ch.nodeType === Node.ELEMENT_NODE) {
        const e = ch as Element;
        if (e.tagName === "BR") continue;
        if (e.tagName === "SPAN" && e.classList.contains("nl-pilcrow")) continue;
      }
      return false;
    }
    return true;
  };

  const emitExternalInput = (inputType: string) => {
    skipInternalInput = true;
    let ev: Event;
    try {
      ev = new InputEvent("input", { bubbles: true, inputType });
    } catch {
      ev = new Event("input", { bubbles: true });
    }
    el.dispatchEvent(ev);
  };

  el.addEventListener("input", () => {
    if (skipInternalInput) {
      skipInternalInput = false;
      return;
    }
    if (composing) {
      currentValue = lfOnly(readDomValue());
      return;
    }
    const next = lfOnly(readDomValue());
    const [start] = selectionOffsets();
    currentValue = next;
    if (!domIsCanonical() || el.ownerDocument.activeElement === el) {
      renderDom(currentValue);
      setCaret(start);
    }
  });

  el.addEventListener("compositionstart", () => {
    composing = true;
  });
  el.addEventListener("compositionend", () => {
    composing = false;
    currentValue = lfOnly(readDomValue());
    renderDom(currentValue);
  });

  el.addEventListener("beforeinput", (e) => {
    const inputEvent = e as InputEvent;
    if (e.defaultPrevented || composing) return;
    const isParagraph = inputEvent.inputType === "insertParagraph" || inputEvent.inputType === "insertLineBreak";
    const isTextNewline = inputEvent.inputType === "insertText" && /[\r\n]/.test(inputEvent.data ?? "");
    if (isParagraph || isTextNewline) {
      e.preventDefault();
      const [start, end] = selectionOffsets();
      const next = currentValue.slice(0, start) + "\n" + currentValue.slice(end);
      currentValue = next;
      renderDom(next);
      setCaret(start + 1);
      emitExternalInput("insertLineBreak");
    }
  });

  el.addEventListener("paste", (e) => {
    e.preventDefault();
    if (composing) return;
    const text = lfOnly(e.clipboardData?.getData("text/plain") ?? "");
    const [start, end] = selectionOffsets();
    const next = currentValue.slice(0, start) + text + currentValue.slice(end);
    currentValue = next;
    renderDom(next);
    setCaret(start + text.length);
    emitExternalInput("insertFromPaste");
  });

  Object.defineProperty(el, "value", {
    get: () => currentValue,
    set: (v: unknown) => {
      currentValue = lfOnly(String(v ?? ""));
      renderDom(currentValue);
    },
  });
  Object.defineProperty(el, "rows", {
    get: () => rowCount,
    set: (r: number) => {
      rowCount = Number(r) || initialRows;
      el.style.minHeight = `calc(${rowCount} * 1.4em + 14px)`;
    },
  });
  Object.defineProperty(el, "placeholder", {
    get: () => el.dataset.placeholder ?? "",
    set: (p: string) => {
      if (p) {
        el.dataset.placeholder = p;
      } else {
        delete el.dataset.placeholder;
      }
    },
  });

  el.rows = initialRows;
  return el;
}
