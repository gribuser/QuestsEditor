import type { QuestDefinition, QuestStageInfo } from "../lua/types";
import { isValidTokenText, makeEmptyStageInfo, parseFlagsInput } from "../lua/fieldPatches";
import type { DraftSession, StageDraftValues } from "../model/draftStore";
import { showConfirmModal } from "./modal";

export class DetailsPanelView {
  constructor(
    private readonly root: HTMLElement,
    private readonly sessionGetter: () => DraftSession,
    private readonly onDraftChanged: () => void,
    private readonly allQuestsGetter: () => QuestDefinition[] = () => [],
  ) {}

  render(quest: QuestDefinition | null): void {
    this.root.innerHTML = "";
    if (!quest) {
      const empty = document.createElement("div");
      empty.className = "details-empty";
      empty.textContent = "Select a quest card to view its details.";
      this.root.appendChild(empty);
      return;
    }

    const session = this.sessionGetter();

    const header = document.createElement("div");
    header.className = "details-header";
    header.innerHTML = `
      <div>
        <h2 class="details-quest-name"></h2>
        <div class="details-source"></div>
      </div>
    `;
    (header.querySelector(".details-quest-name") as HTMLElement).textContent = quest.name;
    (header.querySelector(".details-source") as HTMLElement).textContent = quest.sourcePath;
    this.root.appendChild(header);

    if (!quest.hasPlayerQuest) {
      const note = document.createElement("p");
      note.className = "muted-note";
      note.textContent = "This branch has no PlayerQuest table (technical branch without quest UI).";
      this.root.appendChild(note);
      return;
    }

    if (quest.titleToken !== null) {
      const titleSection = document.createElement("section");
      titleSection.className = "details-section";
      const labelRow = document.createElement("div");
      labelRow.className = "field-label-row";

      const titleTa = this.makeCsvTextarea(() => session.getTitleTokenDraft(quest).trim(), 2, session);
      titleTa.value = session.getCsvText(session.getTitleTokenDraft(quest).trim());

      const tokenInput = this.makeTokenInput(session.getTitleTokenDraft(quest), (val, prev) => {
        session.handleTokenFieldChange(prev, val);
        session.setTitleTokenDraft(quest, val);
        titleTa.value = session.getCsvText(val.trim());
        this.onDraftChanged();
      });

      labelRow.appendChild(tokenInput);
      titleSection.appendChild(labelRow);
      titleSection.appendChild(titleTa);
      const csvNote = document.createElement("div");
      csvNote.className = "field-hint";
      csvNote.textContent = "Text stored in NarrativeDialogs.csv";
      titleSection.appendChild(csvNote);
      this.root.appendChild(titleSection);
    }

    if (quest.stages.length === 0) {
      const none = document.createElement("p");
      none.className = "muted-note";
      none.textContent = "No stages in PlayerQuest.Stages.";
      this.root.appendChild(none);
    }

    const drafts = session.getStageDrafts(quest);

    const renderStageBlock = (
      stage: QuestStageInfo,
      draft: StageDraftValues,
      isAdded: boolean,
      addedIdx: number,
    ): HTMLElement => {
      const pendingRemoval = !isAdded && session.isStageRemoved(quest, stage.index);
      const block = document.createElement("section");
      block.className = pendingRemoval ? "stage-block stage-pending-removal" : "stage-block";

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = pendingRemoval ? "stage-remove-btn pending" : "stage-remove-btn";
      removeBtn.title = pendingRemoval ? "Undo stage removal" : "Remove stage";
      removeBtn.textContent = pendingRemoval ? "↶" : "×";
      removeBtn.addEventListener("click", () => {
        if (isAdded) {
          showConfirmModal("Remove stage?", "Remove stage?", () => {
            session.removeAddedStageDraft(quest, addedIdx);
            this.render(quest);
            this.onDraftChanged();
          });
          return;
        }
        if (session.isStageRemoved(quest, stage.index)) {
          session.cancelStageRemoval(quest, stage.index);
          this.render(quest);
          this.onDraftChanged();
          return;
        }
        showConfirmModal("Remove stage?", "Remove stage?", () => {
          session.removeStage(quest, stage.index);
          this.render(quest);
          this.onDraftChanged();
        });
      });
      block.appendChild(removeBtn);

      if (pendingRemoval) {
        const note = document.createElement("div");
        note.className = "stage-pending-note";
        note.textContent = "Marked for removal — applies on Save";
        block.appendChild(note);
      }

      // Hint: create/remove in draft (applied on Save), editable token and CSV text
      if (draft.hintPresent) {
        const hintWrap = document.createElement("div");
        hintWrap.className = "field-group";
        const labelRow = document.createElement("div");
        labelRow.className = "field-label-row";
        const label = document.createElement("label");
        label.className = "field-label";
        label.textContent = "Hint";
        labelRow.appendChild(label);

        const hintTa = this.makeCsvTextarea(() => draft.hintTokenText.trim(), 3, session);
        hintTa.value = session.getCsvText(draft.hintTokenText.trim());

        const tokenInput = this.makeTokenInput(draft.hintTokenText, (val, prev) => {
          session.handleTokenFieldChange(prev, val);
          draft.hintTokenText = val;
          hintTa.value = session.getCsvText(val.trim());
          this.onDraftChanged();
        });
        labelRow.appendChild(tokenInput);

        const removeHintBtn = this.makeSmallActionButton("×", "hint-remove-btn", "Remove Hint");
        removeHintBtn.addEventListener("click", () => {
          draft.hintPresent = false;
          this.render(quest);
          this.onDraftChanged();
        });
        labelRow.appendChild(removeHintBtn);

        hintWrap.appendChild(labelRow);
        hintWrap.appendChild(hintTa);
        block.appendChild(hintWrap);
      } else {
        const hintWrap = document.createElement("div");
        hintWrap.className = "field-group";
        const labelRow = document.createElement("div");
        labelRow.className = "field-label-row";
        const label = document.createElement("label");
        label.className = "field-label";
        label.textContent = "Hint";
        labelRow.appendChild(label);

        if (!stage.hint) {
          const noneLabel = document.createElement("span");
          noneLabel.className = "field-hint";
          noneLabel.textContent = "none";
          labelRow.appendChild(noneLabel);
        } else {
          const pendingLabel = document.createElement("span");
          pendingLabel.className = "field-hint";
          pendingLabel.textContent = "will be removed on Save";
          labelRow.appendChild(pendingLabel);
        }

        const addHintBtn = this.makeSmallActionButton("+", "hint-add-btn", "Add Hint");
        addHintBtn.addEventListener("click", () => {
          if (stage.hint && draft.hintTokenText === (stage.hint.token ?? "")) {
            draft.hintTokenText = stage.hint.token ?? "";
          } else if (!stage.hint || !draft.hintTokenText) {
            draft.hintTokenText = session.generateDefaultHintToken(quest, this.allQuestsGetter());
          }
          draft.hintPresent = true;
          this.render(quest);
          this.onDraftChanged();
        });
        labelRow.appendChild(addHintBtn);
        hintWrap.appendChild(labelRow);
        block.appendChild(hintWrap);
      }

      block.appendChild(this.makeDivider());

      // Dialogue (editable token + editable PortraitIcon third number + CSV text)
      if (draft.dialogue.length === 0) {
        const dlgWrap = document.createElement("div");
        dlgWrap.className = "field-group";
        const labelRow = document.createElement("div");
        labelRow.className = "field-label-row";
        const label = document.createElement("label");
        label.className = "field-label";
        label.textContent = "Dialogue";
        const noneLabel = document.createElement("span");
        noneLabel.className = "field-hint";
        noneLabel.textContent = "none";
        const addFirstBtn = this.makeSmallActionButton("+", "hint-add-btn", "Add replica");
        addFirstBtn.addEventListener("click", () => {
          session.addReplicaDraftToStage(draft, quest);
          this.render(quest);
          this.onDraftChanged();
        });
        labelRow.append(label, noneLabel, addFirstBtn);
        dlgWrap.appendChild(labelRow);
        block.appendChild(dlgWrap);
      } else {
        draft.dialogue.forEach((d, dlgIdx) => {
          const dlgGroup = document.createElement("div");
          dlgGroup.className = d.present ? "field-group dialogue-group" : "field-group dialogue-group replica-pending-removal";
          const labelRow = document.createElement("div");
          labelRow.className = "field-label-row";

          const replicaLabel = document.createElement("label");
          replicaLabel.className = "field-label";
          replicaLabel.textContent = "Replica";
          labelRow.appendChild(replicaLabel);

          if (!d.present) {
            const pendingLabel = document.createElement("span");
            pendingLabel.className = "field-hint";
            pendingLabel.textContent = "will be removed on Save";
            labelRow.appendChild(pendingLabel);

            const restoreBtn = this.makeSmallActionButton("+", "hint-add-btn", "Restore replica");
            restoreBtn.addEventListener("click", () => {
              d.present = true;
              this.render(quest);
              this.onDraftChanged();
            });
            labelRow.appendChild(restoreBtn);
            dlgGroup.appendChild(labelRow);
            block.appendChild(dlgGroup);
            return;
          }

          const dlgTa = this.makeCsvTextarea(
            () => (draft.dialogue[dlgIdx]?.tokenText ?? "").trim(),
            3,
            session,
          );
          dlgTa.value = session.getCsvText(d.tokenText.trim());

          const tokenInput = this.makeTokenInput(d.tokenText, (val, prev) => {
            session.handleTokenFieldChange(prev, val);
            d.tokenText = val;
            dlgTa.value = session.getCsvText(val.trim());
            this.onDraftChanged();
          });
          labelRow.appendChild(tokenInput);

          const portraitWrap = document.createElement("span");
          portraitWrap.className = "portrait-inline";
          const pLabel = document.createElement("span");
          pLabel.className = "field-label";
          pLabel.textContent = "PortraitIcon";
          const pInput = document.createElement("input");
          pInput.type = "text";
          pInput.inputMode = "numeric";
          pInput.className = "text-input portrait-input";
          pInput.title = "PortraitIcon third value (first two numbers preserved on write)";
          pInput.value = d.portraitText;
          pInput.addEventListener("input", () => {
            d.portraitText = pInput.value;
            const ok = /^-?\d+$/.test(pInput.value.trim());
            pInput.classList.toggle("invalid", !ok);
            this.onDraftChanged();
          });
          portraitWrap.append(pLabel, pInput);
          labelRow.appendChild(portraitWrap);

          const removeReplicaBtn = this.makeSmallActionButton("×", "hint-remove-btn", "Remove replica");
          removeReplicaBtn.addEventListener("click", () => {
            if (d.origIndex === null) {
              draft.dialogue.splice(dlgIdx, 1);
            } else {
              d.present = false;
            }
            this.render(quest);
            this.onDraftChanged();
          });
          labelRow.appendChild(removeReplicaBtn);

          dlgGroup.appendChild(labelRow);
          dlgGroup.appendChild(dlgTa);
          block.appendChild(dlgGroup);
        });

        const addReplicaBtn = document.createElement("button");
        addReplicaBtn.type = "button";
        addReplicaBtn.className = "add-stage-btn add-replica-btn";
        addReplicaBtn.textContent = "Add replica";
        addReplicaBtn.addEventListener("click", () => {
          session.addReplicaDraftToStage(draft, quest);
          this.render(quest);
          this.onDraftChanged();
        });
        block.appendChild(addReplicaBtn);
      }

      block.appendChild(this.makeDivider());

      // RiseStateFlags
      const flagsGroup = this.makeFieldGroup("RiseStateFlags", "comma-separated");
      const flagsInput = document.createElement("input");
      flagsInput.type = "text";
      flagsInput.className = "text-input mono";
      flagsInput.placeholder = "e.g. 0, 1";
      flagsInput.value = draft.riseStateFlagsText;
      const flagsErr = document.createElement("div");
      flagsErr.className = "field-error";
      flagsInput.addEventListener("input", () => {
        draft.riseStateFlagsText = flagsInput.value;
        const valid = parseFlagsInput(flagsInput.value) !== null;
        flagsInput.classList.toggle("invalid", !valid);
        flagsErr.textContent = valid ? "" : "Comma-separated integers, e.g. 0, 1 (or empty)";
        this.onDraftChanged();
      });
      flagsGroup.body.appendChild(flagsInput);
      flagsGroup.body.appendChild(flagsErr);
      block.appendChild(flagsGroup.wrapper);

      // Marker3D
      const markerGroup = this.makeFieldGroup("Marker3D", "int or empty");
      const markerInput = document.createElement("input");
      markerInput.type = "text";
      markerInput.inputMode = "numeric";
      markerInput.className = "text-input";
      markerInput.placeholder = "(empty)";
      markerInput.value = draft.marker3dText;
      const markerErr = document.createElement("div");
      markerErr.className = "field-error";
      markerInput.addEventListener("input", () => {
        draft.marker3dText = markerInput.value;
        this.validateAndRefreshStage(draft, [
          { input: markerInput, err: markerErr },
        ]);
      });
      markerGroup.body.appendChild(markerInput);
      markerGroup.body.appendChild(markerErr);
      block.appendChild(markerGroup.wrapper);

      // QuestIcon: {0, X, Y} shown as two inputs [X]:[Y]
      const iconGroup = this.makeFieldGroup("QuestIcon", "{0, X, Y}");
      const iconRow = document.createElement("div");
      iconRow.className = "icon-input-row";
      const iconX = document.createElement("input");
      iconX.type = "text";
      iconX.inputMode = "numeric";
      iconX.className = "text-input icon-part-input";
      iconX.value = draft.iconXText;
      iconX.placeholder = "X";
      const sep = document.createElement("span");
      sep.className = "icon-sep";
      sep.textContent = ":";
      const iconY = document.createElement("input");
      iconY.type = "text";
      iconY.inputMode = "numeric";
      iconY.className = "text-input icon-part-input";
      iconY.value = draft.iconYText;
      iconY.placeholder = "Y";
      iconRow.append(iconX, sep, iconY);
      const iconErr = document.createElement("div");
      iconErr.className = "field-error";
      const onIconInput = () => {
        draft.iconXText = iconX.value;
        draft.iconYText = iconY.value;
        this.validateAndRefreshStage(draft, [
          { input: iconX, err: iconErr, pair: iconY },
        ]);
      };
      iconX.addEventListener("input", onIconInput);
      iconY.addEventListener("input", onIconInput);
      iconGroup.body.appendChild(iconRow);
      iconGroup.body.appendChild(iconErr);
      block.appendChild(iconGroup.wrapper);

      return block;
    };

    quest.stages.forEach((stage, stageIdx) => {
      this.root.appendChild(renderStageBlock(stage, drafts[stageIdx], false, -1));
    });

    const addedDrafts = session.getAddedStageDrafts(quest);
    addedDrafts.forEach((d, j) => {
      this.root.appendChild(
        renderStageBlock(makeEmptyStageInfo(quest.stages.length + j), d, true, j),
      );
    });

    if (quest.stagesTable) {
      const addStageBtn = document.createElement("button");
      addStageBtn.type = "button";
      addStageBtn.className = "add-stage-btn";
      addStageBtn.textContent = "Add stage";
      addStageBtn.addEventListener("click", () => {
        session.addStageDraft(quest);
        this.render(quest);
        this.onDraftChanged();
      });
      this.root.appendChild(addStageBtn);
    }
  }

  private makeTokenInput(initial: string, onInput: (value: string, previous: string) => void): HTMLInputElement {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "token-input";
    input.spellcheck = false;
    input.value = initial;
    input.size = Math.max(4, initial.length + 1);
    input.addEventListener("input", () => {
      const prev = input.dataset.lastToken ?? initial;
      input.dataset.lastToken = input.value;
      input.size = Math.max(4, input.value.length + 1);
      input.classList.toggle("invalid", !isValidTokenText(input.value));
      onInput(input.value, prev);
    });
    return input;
  }

  private validateAndRefreshStage(
    draft: StageDraftValues,
    bindings: Array<{ input: HTMLInputElement; err: HTMLElement; pair?: HTMLInputElement }>,
  ): void {
    const markerInvalid = draft.marker3dText.trim() !== "" && !/^-?\d+$/.test(draft.marker3dText.trim());
    const xEmpty = draft.iconXText.trim() === "";
    const yEmpty = draft.iconYText.trim() === "";
    const iconInvalid =
      xEmpty !== yEmpty ||
      (!xEmpty && !/^-?\d+$/.test(draft.iconXText.trim())) ||
      (!yEmpty && !/^-?\d+$/.test(draft.iconYText.trim()));

    for (const b of bindings) {
      if (b.pair) {
        b.input.classList.toggle("invalid", iconInvalid);
        b.pair.classList.toggle("invalid", iconInvalid);
        b.err.textContent = iconInvalid ? "Both QuestIcon numbers must be integers (or both empty)" : "";
      } else {
        b.input.classList.toggle("invalid", markerInvalid);
        b.err.textContent = markerInvalid ? "Marker3D must be an integer" : "";
      }
    }

    this.onDraftChanged();
  }

  private makeCsvTextarea(getToken: () => string, rows: number, session: DraftSession): HTMLTextAreaElement {
    const ta = document.createElement("textarea");
    ta.className = "details-textarea";
    ta.rows = rows;
    const token = getToken();
    ta.value = session.getCsvText(token);
    ta.spellcheck = false;
    ta.addEventListener("input", () => {
      session.setCsvText(getToken(), ta.value);
      this.onDraftChanged();
    });
    return ta;
  }

  private makeSmallActionButton(text: string, extraClass: string, title: string): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `hint-action-btn ${extraClass}`;
    btn.title = title;
    btn.textContent = text;
    return btn;
  }

  private makeDivider(): HTMLElement {
    const div = document.createElement("div");
    div.className = "field-divider";
    return div;
  }

  private makeFieldGroup(labelText: string, hintText: string): { wrapper: HTMLElement; body: HTMLElement } {
    const wrapper = document.createElement("div");
    wrapper.className = "field-group";
    const labelRow = document.createElement("div");
    labelRow.className = "field-label-row";
    const label = document.createElement("label");
    label.className = "field-label";
    label.textContent = labelText;
    const hint = document.createElement("span");
    hint.className = "field-hint";
    hint.textContent = hintText;
    labelRow.append(label, hint);
    wrapper.appendChild(labelRow);
    return { wrapper, body: wrapper };
  }
}
