import type { QuestDefinition, QuestStageInfo } from "../lua/types";
import { isValidTokenText, makeEmptyStageInfo, parseFlagsInput, type ReplicaDraftValues } from "../lua/fieldPatches";
import type { DialogAvatar } from "../data/loadSources";

let closeOpenPortraitMenu: (() => void) | null = null;
import type { DraftSession, StageDraftValues } from "../model/draftStore";
import type { TriggerSectionDraft } from "../triggers/triggerDraft";
import { showConfirmModal } from "./modal";
import { triggerStyleFor } from "../model/triggerStyles";
import { stripMarkupTags } from "../model/questGraph";
import { missingLanguagesForTokens } from "../model/localizationGaps";
import { createNewlineEditor, type NewlineEditorElement } from "./newlineEditor";
import {
  CATALOG_DATALIST_ID,
  INTERACTION_STAGES,
  INVENTORY_NATURE_NAMES,
  QUEST_NAMES_DATALIST_ID,
  TRIGGER_EVENT_NAMES,
  resolveCatalogChoice,
  UI_CLICK_BLOCKS,
} from "../triggers/triggerCatalog";
import {
  defaultValueDraftForEvent,
  isSingleLuaTable,
  type TriggerFilterDraft,
  type TriggerValueDraft,
} from "../triggers/triggerDraft";

function isNativeHistoryInput(e: Event): boolean {
  const it = (e as InputEvent).inputType;
  return typeof it === "string" && it.startsWith("history");
}

export class DetailsPanelView {
  private readonly fieldLang = new Map<string, string>();
  private lastRenderedQuestId: string | null = null;
  triggerTabTarget: { section: "StartedOn" | "ProgressOn"; eventName: string } | null = null;
  constructor(
    private readonly root: HTMLElement,
    private readonly sessionGetter: () => DraftSession,
    private readonly onDraftChanged: () => void,
    private readonly allQuestsGetter: () => QuestDefinition[] = () => [],
    private readonly avatarsGetter: () => DialogAvatar[] = () => [],
  ) {}

  private captureOpenDetails(): Map<string, boolean> {
    const map = new Map<string, boolean>();
    for (const d of this.root.querySelectorAll<HTMLDetailsElement>("details")) {
      const key = d.id || d.getAttribute("data-sp-key");
      if (key) map.set(key, d.open);
    }
    return map;
  }

  private applyOpenDetails(map: Map<string, boolean>): void {
    for (const d of this.root.querySelectorAll<HTMLDetailsElement>("details")) {
      const key = d.id || d.getAttribute("data-sp-key");
      if (key && map.has(key)) d.open = map.get(key)!;
    }
  }

  render(quest: QuestDefinition | null): void {
    const prevQuestId = this.lastRenderedQuestId;
    this.lastRenderedQuestId = quest ? quest.id : null;
    const openStates = quest && quest.id === prevQuestId ? this.captureOpenDetails() : new Map<string, boolean>();
    this.root.innerHTML = "";
    if (!quest) {
      const empty = document.createElement("div");
      empty.className = "details-empty";
      empty.textContent = "Select a quest card to view its details.";
      this.root.appendChild(empty);
      return;
    }

    const session = this.sessionGetter();
    const locLangs = [
      { id: "en", label: "EN" },
      ...session.listPoSources().map((src) => ({ id: src.lang, label: src.lang.slice(0, 2).toUpperCase() })),
    ];
    const missingLabelsFor = (tokens: string[]) =>
      missingLanguagesForTokens(tokens, locLangs, (langId, tok) => session.getTextForLang(langId, tok));
    const tokenLocBindings: Array<{ input: HTMLInputElement; getToken: () => string }> = [];
    const langBtnLocBindings: Array<{ buttons: HTMLButtonElement[]; getToken: () => string }> = [];
    const spoilerLocBindings: Array<{ box: HTMLElement; getTokens: () => string[] }> = [];
    const refreshLocIndicators = () => {
      for (const b of tokenLocBindings) {
        const tok = b.getToken();
        const m = missingLabelsFor(tok ? [tok] : []);
        b.input.classList.toggle("missing-loc", m.length > 0);
        b.input.title = m.length > 0 ? "Missing localization text: " + m.join(", ") : "";
      }
      for (const b of langBtnLocBindings) {
        const tok = b.getToken().trim();
        for (const btn of b.buttons ?? []) {
          const langId = btn.dataset.lang || "en";
          const miss = tok.length > 0 && session.getTextForLang(langId, tok).trim() === "";
          btn.classList.toggle("missing-loc", miss);
        }
      }
      for (const b of spoilerLocBindings) {
        const labels = missingLabelsFor(b.getTokens());
        b.box.innerHTML = "";
        for (const label of labels) {
          const span = document.createElement("span");
          span.className = "loc-missing-badge";
          span.textContent = label;
          b.box.appendChild(span);
        }
      }
    };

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

    if (quest.titleToken !== null) {
      const titleSection = document.createElement("section");
      titleSection.className = "details-section";
      const labelRow = document.createElement("div");
      labelRow.className = "field-label-row";

      const titleTa = this.makeCsvTextarea(
        () => session.getTitleTokenDraft(quest).trim(),
        2,
        session,
        () => refreshLocIndicators(),
      );

      const tokenInput = this.makeTokenInput(session.getTitleTokenDraft(quest), session, "token:title:" + quest.id, (val, prev) => {
        session.handleTokenFieldChange(prev, val);
        session.setTitleTokenDraft(quest, val);
        titleTa.value = session.getTextForLang(titleTa.dataset.lang || "en", val.trim());
        refreshLocIndicators();
        this.onDraftChanged();
      });
      tokenLocBindings.push({ input: tokenInput, getToken: () => session.getTitleTokenDraft(quest).trim() });

      labelRow.appendChild(tokenInput);
      const titleLangBtns = this.attachLangTabs(
        labelRow,
        titleTa,
        "title:" + quest.id,
        () => session.getTitleTokenDraft(quest).trim(),
        session,
      );
      langBtnLocBindings.push({ buttons: titleLangBtns, getToken: () => session.getTitleTokenDraft(quest) });
      titleSection.appendChild(labelRow);
      titleSection.appendChild(titleTa);
      this.root.appendChild(titleSection);
    }

    const makeOuterSpoiler = (
      title: string,
      id: string,
    ): { details: HTMLDetailsElement; body: HTMLDivElement; summary: HTMLElement } => {
      const d = document.createElement("details");
      d.className = "details-spoiler";
      d.open = true;
      d.id = id;
      const sum = document.createElement("summary");
      sum.className = "outer-summary";
      sum.textContent = title;
      const body = document.createElement("div");
      body.className = "spoiler-body";
      d.append(sum, body);
      return { details: d, body, summary: sum };
    };

    const startedOnSpoiler = makeOuterSpoiler("StartedOn", "spoiler-started-on");
    const progressOnSpoiler = makeOuterSpoiler("ProgressOn", "spoiler-progress-on");
    this.root.appendChild(startedOnSpoiler.details);
    this.root.appendChild(progressOnSpoiler.details);
    this.renderTriggerSection(startedOnSpoiler.body, quest, "StartedOn", session);
    this.renderTriggerSection(progressOnSpoiler.body, quest, "ProgressOn", session);

    if (!quest.hasPlayerQuest) {
      const note = document.createElement("p");
      note.className = "muted-note";
      note.textContent = "This branch has no PlayerQuest table (technical branch without quest UI).";
      this.root.appendChild(note);
      this.applyOpenDetails(openStates);
      return;
    }

    const stagesSpoiler = makeOuterSpoiler("Stages", "spoiler-stages");
    this.root.appendChild(stagesSpoiler.details);
    const stagesContainer = stagesSpoiler.body;
    const stagesLocBox = document.createElement("span");
    stagesLocBox.className = "spoiler-loc-missing";
    stagesSpoiler.summary.appendChild(stagesLocBox);
    const collectStageDraftTokens = (d: StageDraftValues): string[] => {
      const out: string[] = [];
      if (d.hintPresent && d.hintTokenText.trim()) {
        out.push(d.hintTokenText.trim());
      }
      for (const rd of d.dialogue) {
        if (rd.present && rd.tokenText.trim()) {
          out.push(rd.tokenText.trim());
        }
      }
      return out;
    };
    spoilerLocBindings.push({
      box: stagesLocBox,
      getTokens: () => {
        const all: string[] = [];
        const sd = session.getStageDrafts(quest);
        quest.stages.forEach((st, i) => {
          if (!session.isStageRemoved(quest, st.index) && sd[i]) {
            all.push(...collectStageDraftTokens(sd[i]));
          }
        });
        for (const added of session.getAddedStageDrafts(quest)) {
          all.push(...collectStageDraftTokens(added));
        }
        return all;
      },
    });

    if (quest.stages.length === 0 && session.getAddedStageDrafts(quest).length === 0) {
      const none = document.createElement("p");
      none.className = "muted-note";
      none.textContent = "No stages in PlayerQuest.Stages.";
      stagesContainer.appendChild(none);
    }

    const drafts = session.getStageDrafts(quest);
    let displayedRowNum = 0;

    const renderStageBlock = (
      stage: QuestStageInfo,
      draft: StageDraftValues,
      isAdded: boolean,
      addedIdx: number,
    ): HTMLElement => {
      displayedRowNum++;
      const rowNumber = displayedRowNum;
      const isFirstStage = rowNumber === 1;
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
            session.checkpoint();
            session.removeAddedStageDraft(quest, addedIdx);
            this.render(quest);
            this.onDraftChanged();
          });
          return;
        }
        if (session.isStageRemoved(quest, stage.index)) {
          session.checkpoint();
          session.cancelStageRemoval(quest, stage.index);
          this.render(quest);
          this.onDraftChanged();
          return;
        }
        showConfirmModal("Remove stage?", "Remove stage?", () => {
          session.checkpoint();
          session.removeStage(quest, stage.index);
          this.render(quest);
          this.onDraftChanged();
        });
      });
      if (!isFirstStage) {
        block.appendChild(removeBtn);
      }

      const detailsEl = document.createElement("details");
      detailsEl.className = "stage-details";
      detailsEl.setAttribute("data-sp-key", isAdded ? "added-stage:" + addedIdx : "stage-details:" + stage.index);
      const summaryEl = document.createElement("summary");
      summaryEl.className = "stage-summary";
      const summaryTitleLine = document.createElement("div");
      summaryTitleLine.className = "stage-summary-title";
      const summaryTokensWrap = document.createElement("span");
      summaryTokensWrap.className = "stage-summary-tokens-wrap";
      const summaryTokensEl = document.createElement("span");
      summaryTokensEl.className = "stage-summary-tokens";
      const summaryCountsEl = document.createElement("span");
      summaryCountsEl.className = "stage-summary-counts";
      const rowSpan = document.createElement("span");
      rowSpan.className = "stage-summary-num";
      rowSpan.textContent = rowNumber + ". ";
      summaryTokensWrap.append(rowSpan, summaryTokensEl);
      const stageLocBox = document.createElement("span");
      stageLocBox.className = "spoiler-loc-missing";
      summaryTitleLine.append(summaryTokensWrap, summaryCountsEl, stageLocBox);
      spoilerLocBindings.push({
        box: stageLocBox,
        getTokens: () => (pendingRemoval ? [] : collectStageDraftTokens(draft)),
      });

      const previewEl = document.createElement("div");
      previewEl.className = "stage-summary-preview";
      const hintPreviewLine = document.createElement("div");
      hintPreviewLine.className = "stage-summary-preview-line";
      const repPreviewLine = document.createElement("div");
      repPreviewLine.className = "stage-summary-preview-line";
      previewEl.append(hintPreviewLine, repPreviewLine);

      const updateSummary = () => {
        const toks: string[] = [];
        if (draft.hintPresent && draft.hintTokenText.trim()) {
          toks.push(draft.hintTokenText.trim());
        }
        const presentReps = draft.dialogue.filter((rd) => rd.present);
        for (const rd of presentReps) {
          if (rd.tokenText.trim()) {
            toks.push(rd.tokenText.trim());
          }
        }
        summaryTokensEl.textContent = toks.join(", ");
        summaryCountsEl.textContent = `(R ${presentReps.length}, S ${drafts.length})`;

        const hintToken = draft.hintPresent ? draft.hintTokenText.trim() : "";
        const hintText = hintToken ? stripMarkupTags(session.getTextForLang("en", hintToken)) : "";
        hintPreviewLine.textContent = "Hint: " + hintText;
        hintPreviewLine.title = hintText;
        const repTexts = presentReps
          .map((rd) => stripMarkupTags(session.getTextForLang("en", rd.tokenText.trim())))
          .filter((s) => s.length > 0);
        repPreviewLine.textContent = "Replicas: " + repTexts.join(" · ");
        repPreviewLine.title = repTexts.join("\n");
        refreshLocIndicators();
      };
      updateSummary();
      summaryEl.append(summaryTitleLine, previewEl);

      const content = document.createElement("div");
      content.className = "stage-content";
      detailsEl.append(summaryEl, content);
      block.appendChild(detailsEl);

      if (pendingRemoval) {
        const note = document.createElement("div");
        note.className = "stage-pending-note";
        note.textContent = "Marked for removal — applies on Save";
        content.appendChild(note);
      }

      if (isFirstStage && !draft.dialogue.some((x) => x.present)) {
        block.classList.add("first-stage-invalid");
        const err = document.createElement("div");
        err.className = "field-error first-stage-replica-error";
        err.textContent = "First stage must have at least one replica (it starts when the quest starts).";
        content.appendChild(err);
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

        const hintTa = this.makeCsvTextarea(() => draft.hintTokenText.trim(), 3, session, () => updateSummary());

        const tokenInput = this.makeTokenInput(draft.hintTokenText, session, "token:hint:" + quest.id + ":" + stage.index, (val, prev) => {
          session.handleTokenFieldChange(prev, val);
          draft.hintTokenText = val;
          hintTa.value = session.getTextForLang(hintTa.dataset.lang || "en", val.trim());
          updateSummary();
          this.onDraftChanged();
        });
        tokenLocBindings.push({
          input: tokenInput,
          getToken: () => (draft.hintPresent ? draft.hintTokenText.trim() : ""),
        });
        labelRow.appendChild(tokenInput);

        const removeHintBtn = this.makeSmallActionButton("×", "hint-remove-btn", "Remove Hint");
        removeHintBtn.addEventListener("click", () => {
          session.checkpoint();
          draft.hintPresent = false;
          this.render(quest);
          this.onDraftChanged();
        });
        labelRow.appendChild(removeHintBtn);

        const hintLangBtns = this.attachLangTabs(labelRow, hintTa, "hint:" + quest.id + ":" + stage.index, () => draft.hintTokenText.trim(), session);
        langBtnLocBindings.push({
          buttons: hintLangBtns,
          getToken: () => (draft.hintPresent ? draft.hintTokenText : ""),
        });
        hintWrap.appendChild(labelRow);
        hintWrap.appendChild(hintTa);
        content.appendChild(hintWrap);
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
          session.checkpoint();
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
        content.appendChild(hintWrap);
      }

      content.appendChild(this.makeDivider());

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
          session.checkpoint();
          session.addReplicaDraftToStage(draft, quest);
          this.render(quest);
          this.onDraftChanged();
        });
        labelRow.append(label, noneLabel, addFirstBtn);
        dlgWrap.appendChild(labelRow);
        content.appendChild(dlgWrap);
      } else {
        draft.dialogue.forEach((d, dlgIdx) => {
          const dlgGroup = document.createElement("div");
          dlgGroup.className = d.present ? "field-group dialogue-group" : "field-group dialogue-group replica-pending-removal";
          const labelRow = document.createElement("div");
          labelRow.className = "field-label-row";

          const replicaLabel = document.createElement("label");
          replicaLabel.className = "field-label";
          replicaLabel.textContent = "Replica";

          if (!d.present) {
            labelRow.appendChild(replicaLabel);
            const pendingLabel = document.createElement("span");
            pendingLabel.className = "field-hint";
            pendingLabel.textContent = "will be removed on Save";
            labelRow.appendChild(pendingLabel);

            const restoreBtn = this.makeSmallActionButton("+", "hint-add-btn", "Restore replica");
            restoreBtn.addEventListener("click", () => {
              session.checkpoint();
              d.present = true;
              this.render(quest);
              this.onDraftChanged();
            });
            labelRow.appendChild(restoreBtn);
            dlgGroup.appendChild(labelRow);
            content.appendChild(dlgGroup);
            return;
          }

          const dlgTa = this.makeCsvTextarea(
            () => (draft.dialogue[dlgIdx]?.tokenText ?? "").trim(),
            3,
            session,
            () => updateSummary(),
          );
          dlgTa.value = session.getTextForLang(dlgTa.dataset.lang || "en", d.tokenText.trim());

          const tokenInput = this.makeTokenInput(d.tokenText, session, "token:rep:" + quest.id + ":" + stage.index + ":" + dlgIdx, (val, prev) => {
            session.handleTokenFieldChange(prev, val);
            d.tokenText = val;
            dlgTa.value = session.getTextForLang(dlgTa.dataset.lang || "en", val.trim());
            updateSummary();
            this.onDraftChanged();
          });
          tokenLocBindings.push({
            input: tokenInput,
            getToken: () => (d.present ? (draft.dialogue[dlgIdx]?.tokenText ?? "").trim() : ""),
          });
          const portraitWrap = this.makePortraitSelect(d, session);
          labelRow.appendChild(portraitWrap);
          const colonSep = document.createElement("span");
          colonSep.className = "portrait-rep-sep";
          colonSep.textContent = ":";
          labelRow.appendChild(colonSep);
          labelRow.appendChild(tokenInput);

          const removeReplicaBtn = this.makeSmallActionButton("×", "hint-remove-btn", "Remove replica");
          removeReplicaBtn.addEventListener("click", () => {
            session.checkpoint();
            if (d.origIndex === null) {
              draft.dialogue.splice(dlgIdx, 1);
            } else {
              d.present = false;
            }
            this.render(quest);
            this.onDraftChanged();
          });
          labelRow.appendChild(removeReplicaBtn);

          const dlgLangBtns = this.attachLangTabs(
            labelRow,
            dlgTa,
            "dlg:" + quest.id + ":" + stage.index + ":" + dlgIdx,
            () => (draft.dialogue[dlgIdx]?.tokenText ?? "").trim(),
            session,
          );
          langBtnLocBindings.push({
            buttons: dlgLangBtns,
            getToken: () => (d.present ? (draft.dialogue[dlgIdx]?.tokenText ?? "") : ""),
          });
          dlgGroup.appendChild(labelRow);
          dlgGroup.appendChild(dlgTa);
          content.appendChild(dlgGroup);
        });

        const addReplicaBtn = document.createElement("button");
        addReplicaBtn.type = "button";
        addReplicaBtn.className = "add-stage-btn add-replica-btn";
        addReplicaBtn.textContent = "Add replica";
        addReplicaBtn.addEventListener("click", () => {
          session.checkpoint();
          session.addReplicaDraftToStage(draft, quest);
          this.render(quest);
          this.onDraftChanged();
        });
        content.appendChild(addReplicaBtn);
      }

      content.appendChild(this.makeDivider());

      // RiseStateFlags
      const flagsGroup = this.makeFieldGroup("RiseStateFlags", "comma-separated");
      const flagsInput = document.createElement("input");
      flagsInput.type = "text";
      flagsInput.className = "text-input mono";
      flagsInput.placeholder = "e.g. 0, 1";
      flagsInput.value = draft.riseStateFlagsText;
      const flagsErr = document.createElement("div");
      flagsErr.className = "field-error";
      flagsInput.addEventListener("input", (e) => {
        if (!isNativeHistoryInput(e)) {
          session.checkpointForInput("flags:" + quest.id + ":" + stage.index);
        }
        draft.riseStateFlagsText = flagsInput.value;
        const valid = parseFlagsInput(flagsInput.value) !== null;
        flagsInput.classList.toggle("invalid", !valid);
        flagsErr.textContent = valid ? "" : "Comma-separated integers, e.g. 0, 1 (or empty)";
        this.onDraftChanged();
      });
      flagsGroup.body.appendChild(flagsInput);
      flagsGroup.body.appendChild(flagsErr);
      content.appendChild(flagsGroup.wrapper);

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
      markerInput.addEventListener("input", (e) => {
        if (!isNativeHistoryInput(e)) {
          session.checkpointForInput("marker:" + quest.id + ":" + stage.index);
        }
        draft.marker3dText = markerInput.value;
        this.validateAndRefreshStage(draft, [
          { input: markerInput, err: markerErr },
        ]);
      });
      markerGroup.body.appendChild(markerInput);
      markerGroup.body.appendChild(markerErr);
      content.appendChild(markerGroup.wrapper);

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
      const onIconInput = (e: Event) => {
        if (!isNativeHistoryInput(e)) {
          session.checkpointForInput("icon:" + quest.id + ":" + stage.index);
        }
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
      content.appendChild(iconGroup.wrapper);

      if (!isFirstStage) {
      const progSpoiler = document.createElement("details");
      progSpoiler.className = "stage-progress-spoiler";
      progSpoiler.setAttribute("data-sp-key", isAdded ? "added-prog:" + addedIdx : "stage-prog:" + stage.index);
      progSpoiler.open = true;
      const progSum = document.createElement("summary");
      progSum.className = "inner-spoiler-summary";
      progSum.textContent = "ProgressOn";
      const progBody = document.createElement("div");
      progBody.className = "inner-spoiler-body";
      progSpoiler.append(progSum, progBody);
      if (draft.progressOnTrigger) {
        const scope = isAdded ? "added-stage:" + quest.id + ":" + addedIdx : "stage:" + quest.id + ":" + stage.index;
        this.renderTriggerSectionDraft(progBody, draft.progressOnTrigger, quest, session, scope + ":ProgressOn");
      }
      content.appendChild(progSpoiler);
      }

      return block;
    };

    quest.stages.forEach((stage, stageIdx) => {
      stagesContainer.appendChild(renderStageBlock(stage, drafts[stageIdx], false, -1));
    });

    const addedDrafts = session.getAddedStageDrafts(quest);
    addedDrafts.forEach((d, j) => {
      stagesContainer.appendChild(
        renderStageBlock(makeEmptyStageInfo(quest.stages.length + j), d, true, j),
      );
    });

    if (quest.stagesTable) {
      const addStageBtn = document.createElement("button");
      addStageBtn.type = "button";
      addStageBtn.className = "add-stage-btn";
      addStageBtn.textContent = "Add stage";
      addStageBtn.addEventListener("click", () => {
        session.checkpoint();
        session.addStageDraft(quest);
        this.render(quest);
        this.onDraftChanged();
      });
      stagesContainer.appendChild(addStageBtn);
    }
    this.applyOpenDetails(openStates);
    refreshLocIndicators();
  }

  private renderTriggerSection(
    container: HTMLElement,
    quest: QuestDefinition,
    secName: "StartedOn" | "ProgressOn",
    session: DraftSession,
  ): void {
    this.renderTriggerSectionDraft(container, session.getTriggerSectionDraft(quest, secName), quest, session, "branch:" + secName);
  }

  private renderTriggerSectionDraft(
    container: HTMLElement,
    draft: TriggerSectionDraft,
    quest: QuestDefinition,
    session: DraftSession,
    scopeTag: string,
  ): void {

    // Section-level Delay + CheckModeAND
    const secRow = document.createElement("div");
    secRow.className = "field-label-row trigger-sec-row";

    const delayLabel = document.createElement("span");
    delayLabel.className = "field-label";
    delayLabel.textContent = "Delay";

    const delayInput = document.createElement("input");
    delayInput.type = "text";
    delayInput.className = "text-input mono trigger-delay-input";
    delayInput.placeholder = "none";
    delayInput.title = "Delay in ticks (Lua number/expression, e.g. P2PDOM.TransTicksPerSecond * 5); empty = no delay";
    delayInput.value = draft.delayText;
    const delayErr = document.createElement("div");
    delayErr.className = "field-error";
    delayInput.addEventListener("input", (e) => {
      if (!isNativeHistoryInput(e)) {
        session.checkpointForInput("sec-delay:" + scopeTag);
      }
      draft.delayText = delayInput.value;
      delayInput.classList.remove("invalid");
      delayErr.textContent = "";
      this.onDraftChanged();
    });

    const cmeWrap = document.createElement("label");
    cmeWrap.className = "cme-check-wrap";
    const cmeBox = document.createElement("input");
    cmeBox.type = "checkbox";
    cmeBox.className = "cme-checkbox";
    cmeBox.checked = draft.checkModeAnd;
    const cmeText = document.createElement("span");
    cmeText.className = "field-label";
    cmeText.textContent = "CheckModeAND";
    cmeWrap.append(cmeBox, cmeText);
    cmeBox.addEventListener("change", () => {
      session.checkpoint();
      draft.checkModeAnd = cmeBox.checked;
      this.onDraftChanged();
    });

    secRow.append(delayLabel, delayInput, cmeWrap);
    container.append(secRow, delayErr);

    // Filter rows
    draft.filters.forEach((f, fIdx) => {
      const filterBlock = document.createElement("div");
      filterBlock.className = f.present ? "trigger-filter-block" : "trigger-filter-block filter-pending-removal";
      if (f.value.kind === "NonTable") {
        filterBlock.dataset.nonTable = "1";
      }

      if (!f.present) {
        const row = document.createElement("div");
        row.className = "field-label-row";
        const lbl = document.createElement("span");
        lbl.className = "field-label";
        lbl.textContent = f.eventName;
        const note = document.createElement("span");
        note.className = "field-hint";
        note.textContent = "will be removed on Save";
        const restoreBtn = this.makeSmallActionButton("+", "hint-add-btn", "Restore filter");
        restoreBtn.addEventListener("click", () => {
          session.checkpoint();
          f.present = true;
          this.render(quest);
          this.onDraftChanged();
        });
        row.append(lbl, note, restoreBtn);
        filterBlock.appendChild(row);
        container.appendChild(filterBlock);
        return;
      }

      const header = document.createElement("div");
      header.className = "trigger-filter-header";
      header.appendChild(this.makeTriggerBadge(f.eventName));

      const typeSelect = document.createElement("select");
      typeSelect.className = "trigger-type-select";
      const optionEvents = [...TRIGGER_EVENT_NAMES];
      if (!optionEvents.includes(f.eventName)) {
        optionEvents.unshift(f.eventName);
      }
      for (const ev of optionEvents) {
        const opt = document.createElement("option");
        opt.value = ev;
        opt.textContent = ev;
        opt.selected = ev === f.eventName;
        typeSelect.appendChild(opt);
      }
      if (f.value.kind === "NonTable") {
        typeSelect.disabled = true;
        typeSelect.title = "Non-table trigger value is read-only";
      } else {
        typeSelect.title = "Change trigger event type (key in Triggers)";
      }
      typeSelect.addEventListener("change", () => {
        if (f.value.kind === "NonTable") return;
        session.checkpoint();
        const ctx = session.getTriggerValidationContext();
        f.eventName = typeSelect.value;
        f.value = defaultValueDraftForEvent(typeSelect.value, [...ctx.questNames], ctx.catalogIdx);
        this.render(quest);
        this.onDraftChanged();
      });
      header.appendChild(typeSelect);

      const dropBtn = this.makeSmallActionButton("×", "hint-remove-btn trigger-drop-btn", "Drop trigger filter");
      dropBtn.addEventListener("click", () => {
        session.checkpoint();
        if (f.origIndex === null) {
          draft.filters.splice(fIdx, 1);
        } else {
          f.present = false;
        }
        this.render(quest);
        this.onDraftChanged();
      });
      header.appendChild(dropBtn);
      filterBlock.appendChild(header);

      if (f.value.kind === "NonTable") {
        const nonTbl = document.createElement("div");
        nonTbl.className = "field-label-row non-table-filter";
        const code = document.createElement("code");
        code.className = "readonly-lua-code";
        code.textContent = f.value.source;
        const hint = document.createElement("span");
        hint.className = "field-hint";
        hint.textContent = "non-table trigger value — read-only";
        nonTbl.append(code, hint);
        filterBlock.appendChild(nonTbl);
      } else {
        this.renderTriggerValueBody(filterBlock, quest, f, session, scopeTag);
      }

      container.appendChild(filterBlock);
    });

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "add-stage-btn add-trigger-btn";
    addBtn.textContent = "Add trigger";
    addBtn.addEventListener("click", () => {
      session.checkpoint();
      const used = new Set(draft.filters.filter((x) => x.present).map((x) => x.eventName));
      const chosen = TRIGGER_EVENT_NAMES.find((ev) => !used.has(ev)) ?? TRIGGER_EVENT_NAMES[0];
      const ctx = session.getTriggerValidationContext();
      const newFilter: TriggerFilterDraft = {
        origIndex: null,
        present: true,
        eventName: chosen,
        initialEventName: "",
        value: defaultValueDraftForEvent(chosen, [...ctx.questNames], ctx.catalogIdx),
        initialValue: defaultValueDraftForEvent(chosen, [...ctx.questNames], ctx.catalogIdx),
      };
      draft.filters.push(newFilter);
      this.render(quest);
      this.onDraftChanged();
    });
    container.appendChild(addBtn);
  }

  private makeTriggerBadge(eventName: string): HTMLElement {
    const st = triggerStyleFor(eventName);
    const badge = document.createElement("span");
    badge.className = "trigger-mini-badge";
    badge.style.backgroundColor = st.color;
    badge.style.color = st.textColor;
    badge.textContent = st.letter;
    return badge;
  }

  private makeCompactTextInput(
    value: string,
    placeholder: string,
    editKey: string,
    session: DraftSession,
    onChange: (v: string) => void,
  ): HTMLInputElement {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "text-input trig-compact-input";
    input.placeholder = placeholder;
    input.value = value;
    input.addEventListener("input", (e) => {
      if (!isNativeHistoryInput(e)) {
        session.checkpointForInput(editKey);
      }
      onChange(input.value);
      this.onDraftChanged();
    });
    return input;
  }

  private makeCatalogSmartInput(
    value: string,
    placeholder: string,
    editKey: string,
    session: DraftSession,
    onChange: (v: string) => void,
    required = false,
  ): HTMLInputElement {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "text-input catalog-smart-input";
    input.setAttribute("list", CATALOG_DATALIST_ID);
    input.placeholder = placeholder;
    input.value = value;
    input.title = "Search structure/cargo by name or ID (must pick existing item from list)";
    input.addEventListener("input", (e) => {
      if (!isNativeHistoryInput(e)) {
        session.checkpointForInput(editKey);
      }
      onChange(input.value);
      const v = input.value.trim();
      const invalid = v === "" ? required : resolveCatalogChoice(v, session.getTriggerValidationContext().catalogIdx) === null;
      input.classList.toggle("invalid", invalid);
      this.onDraftChanged();
    });
    return input;
  }

  private makeMiniRowBtn(text: string, cls: string, title: string, onClick: () => void): HTMLButtonElement {
    const b = this.makeSmallActionButton(text, cls, title);
    b.addEventListener("click", onClick);
    return b;
  }

  private renderTriggerValueBody(
    parent: HTMLElement,
    quest: QuestDefinition,
    f: TriggerFilterDraft,
    session: DraftSession,
    scopeTag: string,
  ): void {
    const v: TriggerValueDraft = f.value;

    if (v.kind === "GameProgress") {
      v.rows.forEach((row, rIdx) => {
        const rowEl = document.createElement("div");
        rowEl.className = "field-label-row trig-inner-row";
        const qInput = document.createElement("input");
        qInput.type = "text";
        qInput.className = "text-input quest-smart-input";
        qInput.setAttribute("list", QUEST_NAMES_DATALIST_ID);
        qInput.placeholder = "Quest name";
        qInput.title = "Pick existing quest name (searchable)";
        qInput.value = row.key;
        qInput.addEventListener("input", (e) => {
          if (!isNativeHistoryInput(e)) {
            session.checkpointForInput("gpq:" + scopeTag + ":" + f.eventName + ":" + rIdx);
          }
          row.key = qInput.value;
          const valid = session.getTriggerValidationContext().questNames.has(qInput.value.trim());
          qInput.classList.toggle("invalid", !valid);
          this.onDraftChanged();
        });
        const stInput = this.makeCompactTextInput(
          row.statesText,
          "-1",
          "gps:" + scopeTag + ":" + f.eventName + ":" + rIdx,
          session,
          (val) => { row.statesText = val; },
        );
        stInput.classList.add("states-input");
        stInput.title = "-1 = finished state; non-negative numbers = flag bits";

        rowEl.append(qInput, stInput);
        if (v.rows.length > 1) {
          rowEl.appendChild(this.makeMiniRowBtn("×", "hint-remove-btn", "Remove condition row", () => {
            session.checkpoint();
            v.rows.splice(rIdx, 1);
            this.render(quest);
            this.onDraftChanged();
          }));
        }
        parent.appendChild(rowEl);
      });
      parent.appendChild(this.makeMiniRowBtn("+", "hint-add-btn trig-add-subrow", "Add quest condition row", () => {
        session.checkpoint();
        const used = new Set(v.rows.map((r) => r.key.trim()));
        const names = [...session.getTriggerValidationContext().questNames].sort();
        const key = names.find((n) => !used.has(n)) ?? names[0] ?? "";
        v.rows.push({ key, statesText: "-1" });
        this.render(quest);
        this.onDraftChanged();
      }));
      return;
    }

    if (v.kind === "Construction") {
      const topRow = document.createElement("div");
      topRow.className = "field-label-row trig-inner-row";
      const bLbl = document.createElement("span");
      bLbl.className = "field-hint";
      bLbl.textContent = "bIsOk";
      const bSel = document.createElement("select");
      bSel.className = "trigger-small-select";
      for (const [val, label] of [["", "any (omit)"], ["true", "true"], ["false", "false"]] as const) {
        const o = document.createElement("option");
        o.value = val;
        o.textContent = label;
        o.selected = v.bIsOk === val;
        bSel.appendChild(o);
      }
      bSel.addEventListener("change", () => {
        session.checkpoint();
        v.bIsOk = bSel.value;
        this.onDraftChanged();
      });

      const compLbl = document.createElement("span");
      compLbl.className = "field-label";
      compLbl.textContent = "Composition";
      const addCompBtn = this.makeMiniRowBtn("+", "hint-add-btn", "Add composition row", () => {
        session.checkpoint();
        v.rows.push({ c1: "", c2: "", minLvl: "", bOk: "nil", num: "1" });
        this.render(quest);
        this.onDraftChanged();
      });
      topRow.append(bLbl, bSel, compLbl, addCompBtn);
      parent.appendChild(topRow);

      v.rows.forEach((r, rIdx) => {
        const rowEl = document.createElement("div");
        rowEl.className = "trig-comp-row";
        const mkCell = (lblText: string, input: HTMLElement) => {
          const w = document.createElement("label");
          w.className = "trig-cell";
          const s = document.createElement("span");
          s.className = "field-hint";
          s.textContent = lblText;
          w.append(s, input);
          return w;
        };
        rowEl.appendChild(mkCell("Class[1]", this.makeCatalogSmartInput(r.c1, "any", "cc1:" + scopeTag + ":" + f.eventName + ":" + rIdx, session, (val) => { r.c1 = val; })));
        rowEl.appendChild(mkCell("Recipe[2]", this.makeCatalogSmartInput(r.c2, "any", "cc2:" + scopeTag + ":" + f.eventName + ":" + rIdx, session, (val) => { r.c2 = val; })));
        rowEl.appendChild(mkCell("Lvl[3]", this.makeCompactTextInput(r.minLvl, "0", "cl:" + scopeTag + ":" + f.eventName + ":" + rIdx, session, (val) => { r.minLvl = val; })));
        rowEl.appendChild(mkCell("Num[5]", this.makeCompactTextInput(r.num, "1", "cn:" + scopeTag + ":" + f.eventName + ":" + rIdx, session, (val) => { r.num = val; })));
        rowEl.appendChild(this.makeMiniRowBtn("×", "hint-remove-btn", "Remove composition row", () => {
          session.checkpoint();
          v.rows.splice(rIdx, 1);
          this.render(quest);
          this.onDraftChanged();
        }));
        parent.appendChild(rowEl);
      });
      return;
    }

    if (v.kind === "Location") {
      v.rows.forEach((r, rIdx) => {
        const rowEl = document.createElement("div");
        rowEl.className = "field-label-row trig-inner-row trig-loc-row";
        const fields: Array<[string, keyof typeof r]> = [["X", "x"], ["Y", "y"], ["Dist", "dist"], ["Z", "z"], ["ZDist", "zdist"]];
        fields.forEach(([lbl, key]) => {
          const w = document.createElement("label");
          w.className = "trig-cell trig-loc-cell";
          const s = document.createElement("span");
          s.className = "field-hint";
          s.textContent = lbl;
          const inp = this.makeCompactTextInput(r[key], lbl, "loc:" + key + ":" + scopeTag + ":" + f.eventName + ":" + rIdx, session, (val) => { r[key] = val; });
          inp.classList.add("mono");
          w.append(s, inp);
          rowEl.appendChild(w);
        });
        rowEl.appendChild(this.makeMiniRowBtn("×", "hint-remove-btn", "Remove point", () => {
          session.checkpoint();
          v.rows.splice(rIdx, 1);
          this.render(quest);
          this.onDraftChanged();
        }));
        parent.appendChild(rowEl);
      });
      parent.appendChild(this.makeMiniRowBtn("+", "hint-add-btn trig-add-subrow", "Add point", () => {
        session.checkpoint();
        v.rows.push({ x: "0", y: "0", dist: "100", z: "", zdist: "" });
        this.render(quest);
        this.onDraftChanged();
      }));
      return;
    }

    if (v.kind === "Interaction") {
      const row1 = document.createElement("div");
      row1.className = "field-label-row trig-inner-row";
      const sLbl = document.createElement("span");
      sLbl.className = "field-label";
      sLbl.textContent = "Stage";
      const sSel = document.createElement("select");
      sSel.className = "trigger-small-select";
      for (const st of ["", ...INTERACTION_STAGES]) {
        const o = document.createElement("option");
        o.value = st;
        o.textContent = st === "" ? "any" : st;
        o.selected = v.stage === st;
        sSel.appendChild(o);
      }
      sSel.addEventListener("change", () => {
        session.checkpoint();
        v.stage = sSel.value;
        this.onDraftChanged();
      });
      row1.append(sLbl, sSel);

      const row2 = document.createElement("div");
      row2.className = "trig-comp-row";
      row2.appendChild(this.makeCatalogSmartInput(v.classId, "ClassID[2] (any)", "ic:" + scopeTag + ":" + f.eventName, session, (val) => { v.classId = val; }));
      row2.appendChild(this.makeCatalogSmartInput(v.recipeId, "RecipeID[3] (any)", "ir:" + scopeTag + ":" + f.eventName, session, (val) => { v.recipeId = val; }));
      row2.appendChild(this.makeCompactTextInput(v.uid, "UID[4]", "iu:" + scopeTag + ":" + f.eventName, session, (val) => { v.uid = val; }));
      parent.append(row1, row2);
      return;
    }

    if (v.kind === "Loot") {
      v.rows.forEach((r, rIdx) => {
        const rowEl = document.createElement("div");
        rowEl.className = "trig-comp-row";
        const nSel = document.createElement("select");
        nSel.className = "trigger-small-select nature-select";
        nSel.title = "InventoryNature (ToInventory.Nature)";
        const natures = [...INVENTORY_NATURE_NAMES];
        if (!natures.includes(r.nature)) natures.unshift(r.nature);
        for (const n of natures) {
          const o = document.createElement("option");
          o.value = n;
          o.textContent = n;
          o.selected = r.nature === n;
          nSel.appendChild(o);
        }
        nSel.addEventListener("change", () => {
          session.checkpoint();
          r.nature = nSel.value;
          this.onDraftChanged();
        });
        rowEl.appendChild(nSel);
        rowEl.appendChild(this.makeCatalogSmartInput(r.cargo, "Cargo item/group", "lc:" + scopeTag + ":" + f.eventName + ":" + rIdx, session, (val) => { r.cargo = val; }, true));
        rowEl.appendChild(this.makeCompactTextInput(r.minLvl, "Lvl", "ll:" + scopeTag + ":" + f.eventName + ":" + rIdx, session, (val) => { r.minLvl = val; }));
        rowEl.appendChild(this.makeCompactTextInput(r.count, "Count", "lq:" + scopeTag + ":" + f.eventName + ":" + rIdx, session, (val) => { r.count = val; }));
        rowEl.appendChild(this.makeMiniRowBtn("×", "hint-remove-btn", "Remove loot row", () => {
          session.checkpoint();
          v.rows.splice(rIdx, 1);
          this.render(quest);
          this.onDraftChanged();
        }));
        parent.appendChild(rowEl);
      });
      parent.appendChild(this.makeMiniRowBtn("+", "hint-add-btn trig-add-subrow", "Add loot filter row", () => {
        session.checkpoint();
        const firstCat = session.getTriggerValidationContext().catalogIdx.byName.get("Energy");
        const cargo = firstCat ? firstCat.name + " (" + firstCat.id + ")" : "";
        v.rows.push({ nature: "AvatarBackpack", cargo, minLvl: "0", count: "1" });
        this.render(quest);
        this.onDraftChanged();
      }));
      return;
    }

    if (v.kind === "UI") {
      v.rows.forEach((r, rIdx) => {
        const rowEl = document.createElement("div");
        rowEl.className = "field-label-row trig-inner-row";
        const bSel = document.createElement("select");
        bSel.className = "trigger-small-select";
        for (const b of ["", ...UI_CLICK_BLOCKS]) {
          const o = document.createElement("option");
          o.value = b;
          o.textContent = b === "" ? "any block" : b;
          o.selected = r.block === b;
          bSel.appendChild(o);
        }
        bSel.addEventListener("change", () => {
          session.checkpoint();
          r.block = bSel.value;
          this.onDraftChanged();
        });
        const tInp = this.makeCompactTextInput(r.tag, "Tag (e.g. Open)", "ut:" + scopeTag + ":" + f.eventName + ":" + rIdx, session, (val) => { r.tag = val; });
        tInp.classList.add("ui-tag-input");
        rowEl.append(bSel, tInp, this.makeMiniRowBtn("×", "hint-remove-btn", "Remove UI click pair", () => {
          session.checkpoint();
          v.rows.splice(rIdx, 1);
          this.render(quest);
          this.onDraftChanged();
        }));
        parent.appendChild(rowEl);
      });
      parent.appendChild(this.makeMiniRowBtn("+", "hint-add-btn trig-add-subrow", "Add UI click pair", () => {
        session.checkpoint();
        v.rows.push({ block: "GlobalMap", tag: "Open" });
        this.render(quest);
        this.onDraftChanged();
      }));
      return;
    }

    if (v.kind === "Direct") {
      const hint = document.createElement("div");
      hint.className = "field-hint";
      hint.textContent = "DirectTrigger handler matches on trigger alone (filter table content unused).";
      parent.appendChild(hint);
      return;
    }

    if (v.kind === "RawTable") {
      const ta = document.createElement("textarea");
      ta.className = "details-textarea raw-trigger-lua mono";
      ta.rows = 2;
      ta.value = v.source;
      ta.addEventListener("input", (e) => {
        if (!isNativeHistoryInput(e)) {
          session.checkpointForInput("rawtrig:" + scopeTag + ":" + f.eventName);
        }
        v.source = ta.value;
        ta.classList.toggle("invalid", !isSingleLuaTable(ta.value));
        this.onDraftChanged();
      });
      parent.appendChild(ta);
    }
  }

  private makePortraitSelect(d: ReplicaDraftValues, session: DraftSession): HTMLElement {
    const root = document.createElement("span");
    root.className = "portrait-select";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "portrait-select-btn";
    btn.setAttribute("aria-haspopup", "listbox");
    btn.setAttribute("aria-expanded", "false");

    const menu = document.createElement("div");
    menu.className = "portrait-select-menu";
    menu.setAttribute("role", "listbox");
    menu.hidden = true;

    root.append(btn, menu);

    const getIconset = () => {
      const n = Number(d.portraitSetText.trim());
      return d.portraitSetText.trim() !== "" && Number.isInteger(n) ? n : 5;
    };
    const getOptions = () =>
      this.avatarsGetter()
        .filter((a) => a.iconset === getIconset())
        .slice()
        .sort((a, b) => a.x - b.x || a.y - b.y);

    const renderBtn = () => {
      const iconset = getIconset();
      const options = getOptions();
      const hasCoords = /^-?\d+$/.test(d.portraitXText.trim()) && /^-?\d+$/.test(d.portraitText.trim());
      const x = Number(d.portraitXText.trim());
      const y = Number(d.portraitText.trim());
      const found = hasCoords && d.portraitText.trim() !== "" ? options.find((a) => a.x === x && a.y === y) : undefined;

      btn.innerHTML = "";
      const lbl = document.createElement("span");
      lbl.className = "portrait-select-label";
      if (found) {
        const img = document.createElement("img");
        img.className = "portrait-thumb";
        img.width = 20;
        img.height = 20;
        img.alt = "";
        img.src = found.dataUrl;
        btn.appendChild(img);
        lbl.textContent = `${found.x}:${found.y}`;
        btn.classList.remove("invalid");
        btn.title = `PortraitIcon {${iconset}, ${found.x}, ${found.y}}`;
      } else if (hasCoords && d.portraitText.trim() !== "") {
        lbl.textContent = `${x}:${y}`;
        btn.classList.add("invalid");
        btn.title = `Avatar ${iconset}/${x}_${y}.png not found in Iconsets/${iconset}`;
      } else {
        lbl.textContent = "None";
        btn.classList.add("invalid");
        btn.title = "PortraitIcon must be selected (None is not allowed)";
      }
      btn.appendChild(lbl);
      const caret = document.createElement("span");
      caret.className = "portrait-select-caret";
      caret.textContent = "▾";
      btn.appendChild(caret);
    };

    const onDocClick = (ev: MouseEvent) => {
      if (!root.contains(ev.target as Node)) {
        closeMenu();
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        closeMenu();
      }
    };
    const closeMenu = () => {
      menu.hidden = true;
      btn.setAttribute("aria-expanded", "false");
      document.removeEventListener("click", onDocClick);
      document.removeEventListener("keydown", onKeyDown, true);
      if (closeOpenPortraitMenu === closeMenu) {
        closeOpenPortraitMenu = null;
      }
    };
    const choose = (apply: () => void) => {
      session.checkpoint();
      apply();
      renderBtn();
      closeMenu();
      this.onDraftChanged();
    };
    const openMenu = () => {
      closeOpenPortraitMenu?.();
      closeOpenPortraitMenu = closeMenu;
      menu.innerHTML = "";

      const options = getOptions();
      if (options.length === 0) {
        const empty = document.createElement("div");
        empty.className = "portrait-select-option";
        empty.textContent = `No PNG avatars in Iconsets/${getIconset()}`;
        menu.appendChild(empty);
      }

      const curX = Number(d.portraitXText.trim());
      const curY = Number(d.portraitText.trim());
      for (const a of options) {
        const opt = document.createElement("div");
        opt.className =
          "portrait-select-option" +
          (d.portraitText.trim() !== "" && a.x === curX && a.y === curY && a.iconset === getIconset() ? " selected" : "");
        opt.setAttribute("role", "option");
        opt.dataset.iconset = String(a.iconset);
        opt.dataset.x = String(a.x);
        opt.dataset.y = String(a.y);
        opt.title = `PortraitIcon {${a.iconset}, ${a.x}, ${a.y}} — Iconsets/${a.iconset}/${a.x}_${a.y}.png`;

        const img = document.createElement("img");
        img.className = "portrait-thumb";
        img.width = 20;
        img.height = 20;
        img.alt = "";
        img.src = a.dataUrl;
        const textSpan = document.createElement("span");
        textSpan.className = "portrait-option-coords";
        textSpan.textContent = `${a.x}:${a.y}`;
        opt.append(img, textSpan);

        opt.addEventListener("click", (e) => {
          e.stopPropagation();
          choose(() => {
            d.portraitSetText = String(a.iconset);
            d.portraitXText = String(a.x);
            d.portraitText = String(a.y);
          });
        });
        menu.appendChild(opt);
      }

      menu.hidden = false;
      btn.setAttribute("aria-expanded", "true");
      document.addEventListener("click", onDocClick);
      document.addEventListener("keydown", onKeyDown, true);
    };

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (menu.hidden) {
        openMenu();
      } else {
        closeMenu();
      }
    });

    renderBtn();
    return root;
  }

  private makeTokenInput(
    initial: string,
    session: DraftSession,
    editKey: string,
    onInput: (value: string, previous: string) => void,
  ): HTMLInputElement {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "token-input";
    input.spellcheck = false;
    input.value = initial;
    input.size = Math.max(4, initial.length + 1);
    input.addEventListener("input", (e) => {
      if (!isNativeHistoryInput(e)) {
        session.checkpointForInput(editKey);
      }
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

  private makeCsvTextarea(
    getToken: () => string,
    rows: number,
    session: DraftSession,
    onTextChanged?: () => void,
  ): NewlineEditorElement {
    const ta = createNewlineEditor(rows);
    ta.dataset.lang = "en";
    const token = getToken();
    ta.value = session.getTextForLang("en", token);
    ta.spellcheck = false;
    ta.addEventListener("input", (e) => {
      const lang = ta.dataset.lang || "en";
      if (!isNativeHistoryInput(e)) {
        session.checkpointForInput("txt:" + lang + ":" + getToken());
      }
      session.setTextForLang(lang, getToken(), ta.value);
      onTextChanged?.();
      this.onDraftChanged();
    });
    return ta;
  }

  private attachLangTabs(
    labelRow: HTMLElement,
    ta: NewlineEditorElement,
    fieldId: string,
    getToken: () => string,
    session: DraftSession,
  ): HTMLButtonElement[] {
    const tabs = document.createElement("div");
    tabs.className = "lang-tabs";

    const langs: Array<{ id: string; label: string; title: string }> = [
      { id: "en", label: "EN", title: "English — NarrativeDialogs.csv" },
      ...session.listPoSources().map((src) => ({
        id: src.lang,
        label: src.label,
        title: src.lang + " — Primitive.po msgstr",
      })),
    ];

    const buttons: HTMLButtonElement[] = [];
    const selectLang = (langId: string) => {
      this.fieldLang.set(fieldId, langId);
      ta.dataset.lang = langId;
      ta.value = session.getTextForLang(langId, getToken());
      ta.placeholder = langId === "en" ? "" : "No translation in " + langId + " yet";
      for (const b of buttons) {
        b.classList.toggle("active", (b.dataset.lang || "en") === langId);
      }
    };

    for (const info of langs) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "lang-tab-btn";
      b.dataset.lang = info.id;
      b.title = info.title;
      b.textContent = info.label;
      b.addEventListener("pointerdown", (e) => {
        // Keep focus behavior simple: normal button click, do not blur-edit unexpectedly
        e.stopPropagation();
      });
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        selectLang(info.id);
      });
      buttons.push(b);
      tabs.appendChild(b);
    }

    labelRow.appendChild(tabs);
    const initial = this.fieldLang.get(fieldId) || "en";
    selectLang(langs.some((l) => l.id === initial) ? initial : "en");
    return buttons;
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
