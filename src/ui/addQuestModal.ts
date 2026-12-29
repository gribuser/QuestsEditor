import { normalizeNewQuestRelativeFile, suggestNewQuestRelativeFile } from "../lua/newQuestTemplate";

export interface AddQuestSourceFile {
  path: string;
  absPath: string;
  hash: string;
}

export interface AddQuestSubmitParams {
  questName: string;
  isNewFile: boolean;
  targetPath: string;
  targetAbsPath: string;
  newRelFileInput: string;
  selectedSourceFile: AddQuestSourceFile | null;
}

export interface AddQuestModalOptions {
  existingQuestIds: readonly string[];
  sourceFiles: readonly AddQuestSourceFile[];
  selectedQuestId: string | null;
  defaultTargetPath: string | null;
  defaultDirRel: string;
  onSubmit: (params: AddQuestSubmitParams) => string | null;
}

export function validateNewQuestName(nameRaw: string, existingIds: readonly string[]): string | null {
  const name = nameRaw.trim();
  if (!name) {
    return "Quest name must not be empty";
  }
  if (/[\x00-\x1f"]/.test(name)) {
    return "Quest name must not contain control characters or double quotes";
  }
  if (name.toLowerCase() === "bootstrap") {
    return '"Bootstrap" is a reserved hardcoded root name';
  }
  if (existingIds.includes(name)) {
    return `A quest named "${name}" already exists`;
  }
  return null;
}

const NEW_FILE_VALUE = "__new__";

export function showAddQuestModal(options: AddQuestModalOptions): void {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";

  const dialog = document.createElement("div");
  dialog.className = "modal-dialog add-quest-dialog";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");

  const heading = document.createElement("h2");
  heading.textContent = "Add quest";

  // Quest name row
  const nameGroup = document.createElement("div");
  nameGroup.className = "add-quest-field";
  const nameLabel = document.createElement("label");
  nameLabel.className = "field-label";
  nameLabel.textContent = "Quest name";
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.className = "text-input add-quest-name-input";
  nameInput.placeholder = "e.g. Intro.125";
  nameInput.spellcheck = false;
  nameGroup.append(nameLabel, nameInput);

  // Target file select
  const fileGroup = document.createElement("div");
  fileGroup.className = "add-quest-field";
  const fileLabel = document.createElement("label");
  fileLabel.className = "field-label";
  fileLabel.textContent = "Target file";
  const fileSelect = document.createElement("select");
  fileSelect.className = "text-input add-quest-file-select";

  const shortPath = (p: string) => {
    const norm = p.replace(/\\/g, "/");
    const prefix = "Lua/200_GameProgress/";
    return norm.startsWith(prefix) ? norm.slice(prefix.length) : norm;
  };

  const sortedFiles = [...options.sourceFiles].sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  const newOpt = document.createElement("option");
  newOpt.value = NEW_FILE_VALUE;
  newOpt.textContent = "(New file)";
  fileSelect.appendChild(newOpt);
  for (const f of sortedFiles) {
    const o = document.createElement("option");
    o.value = f.path;
    o.textContent = shortPath(f.path);
    o.title = f.path;
    fileSelect.appendChild(o);
  }
  fileSelect.value = NEW_FILE_VALUE;
  fileGroup.append(fileLabel, fileSelect);

  // New filename row (only when "(New file)" chosen)
  const filenameGroup = document.createElement("div");
  filenameGroup.className = "add-quest-field add-quest-filename-group";
  const fnLabel = document.createElement("label");
  fnLabel.className = "field-label";
  fnLabel.textContent = "Filename";
  const fnHint = document.createElement("span");
  fnHint.className = "field-hint";
  fnHint.textContent = "in Lua/200_GameProgress/";
  fnLabel.appendChild(fnHint);
  const filenameInput = document.createElement("input");
  filenameInput.type = "text";
  filenameInput.className = "text-input add-quest-filename-input";
  filenameInput.spellcheck = false;
  filenameGroup.append(fnLabel, filenameInput);

  const computeDefaultFilename = () =>
    suggestNewQuestRelativeFile(nameInput.value, options.sourceFiles.map((f) => f.path), options.defaultDirRel);

  let filenameEdited = false;
  filenameInput.value = computeDefaultFilename();
  filenameInput.addEventListener("input", () => {
    filenameEdited = true;
    errorEl.textContent = "";
  });
  nameInput.addEventListener("input", () => {
    if (!filenameEdited) {
      filenameInput.value = computeDefaultFilename();
    }
    errorEl.textContent = "";
  });
  fileSelect.addEventListener("change", () => {
    const isNew = fileSelect.value === NEW_FILE_VALUE;
    filenameGroup.hidden = !isNew;
    if (isNew && !filenameEdited) {
      filenameInput.value = computeDefaultFilename();
    }
    errorEl.textContent = "";
  });
  filenameGroup.hidden = fileSelect.value !== NEW_FILE_VALUE;

  const note = document.createElement("p");
  note.className = "add-quest-note";
  note.textContent = options.selectedQuestId
    ? `StartedOn: GameProgress trigger from currently selected quest "${options.selectedQuestId}"`
    : "StartedOn: none (no quest selected on canvas)";

  const errorEl = document.createElement("div");
  errorEl.className = "field-error add-quest-error";

  const buttons = document.createElement("div");
  buttons.className = "modal-buttons";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.textContent = "Cancel";
  const okBtn = document.createElement("button");
  okBtn.type = "button";
  okBtn.className = "modal-ok-btn modal-primary-btn";
  okBtn.textContent = "Create";
  buttons.append(cancelBtn, okBtn);

  dialog.append(heading, nameGroup, fileGroup, filenameGroup, note, errorEl, buttons);
  backdrop.appendChild(dialog);
  document.body.appendChild(backdrop);

  const close = () => {
    backdrop.remove();
    window.removeEventListener("keydown", onKeyDown, true);
  };

  const submit = () => {
    const questName = nameInput.value.trim();
    const nameErr = validateNewQuestName(questName, options.existingQuestIds);
    if (nameErr) {
      errorEl.textContent = nameErr;
      nameInput.focus();
      return;
    }

    if (fileSelect.value === NEW_FILE_VALUE) {
      const norm = normalizeNewQuestRelativeFile(filenameInput.value);
      if (!norm.ok) {
        errorEl.textContent = norm.error;
        filenameInput.focus();
        return;
      }
      const err = options.onSubmit({
        questName,
        isNewFile: true,
        targetPath: norm.relPath,
        targetAbsPath: "",
        newRelFileInput: filenameInput.value,
        selectedSourceFile: null,
      });
      if (err) {
        errorEl.textContent = err;
        return;
      }
      close();
      return;
    }

    const chosen = sortedFiles.find((f) => f.path === fileSelect.value) ?? null;
    if (!chosen) {
      errorEl.textContent = "Choose a target file";
      return;
    }
    const err = options.onSubmit({
      questName,
      isNewFile: false,
      targetPath: chosen.path,
      targetAbsPath: chosen.absPath,
      newRelFileInput: "",
      selectedSourceFile: chosen,
    });
    if (err) {
      errorEl.textContent = err;
      return;
    }
    close();
  };

  cancelBtn.addEventListener("click", close);
  okBtn.addEventListener("click", submit);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      e.stopPropagation();
      submit();
      return;
    }
    if (e.key === "Tab") {
      const focusables = [...dialog.querySelectorAll<HTMLElement>("input, select, button")].filter(
        (el) => !el.closest<HTMLElement>("[hidden]"),
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey && (active === first || !dialog.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !dialog.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  window.addEventListener("keydown", onKeyDown, true);
  nameInput.focus();
}
