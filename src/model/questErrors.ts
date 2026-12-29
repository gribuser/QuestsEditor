import type { QuestDefinition } from "../lua/types";
import type { DraftSession } from "./draftStore";
import type { DialogAvatar } from "../data/loadSources";
import { isValidPortraitDraft, type StageDraftValues } from "../lua/fieldPatches";

export function computeQuestErrorReasons(
  quest: QuestDefinition,
  session: DraftSession,
  avatars: readonly DialogAvatar[],
): string[] {
  const errors: string[] = [];

  const orderedStages: StageDraftValues[] = [];
  const stageDrafts = session.getStageDrafts(quest);
  quest.stages.forEach((st, i) => {
    if (!session.isStageRemoved(quest, st.index) && stageDrafts[i]) {
      orderedStages.push(stageDrafts[i]);
    }
  });
  for (const d of session.getAddedStageDrafts(quest)) {
    orderedStages.push(d);
  }

  let badPortrait = false;
  for (const d of orderedStages) {
    for (const r of d.dialogue) {
      if (!r.present) continue;
      if (!isValidPortraitDraft(r)) {
        badPortrait = true;
        continue;
      }
      if (avatars.length > 0) {
        const iconset = Number(r.portraitSetText.trim());
        const x = Number(r.portraitXText.trim());
        const y = Number(r.portraitText.trim());
        if (!avatars.some((a) => a.iconset === iconset && a.x === x && a.y === y)) {
          badPortrait = true;
        }
      }
    }
  }
  if (badPortrait) {
    errors.push("A replica has no portrait set or PortraitIcon points to a nonexistent image");
  }

  if (orderedStages.length === 0) {
    errors.push("Quest has no stages");
  } else {
    const first = orderedStages[0];
    if (first.progressOnTrigger && first.progressOnTrigger.filters.some((f) => f.present)) {
      errors.push("First stage has ProgressOn triggers");
    }
    if (!first.dialogue.some((r) => r.present && r.tokenText.trim() !== "")) {
      errors.push("First stage has no valid replica");
    }
  }

  const branchProgressOn = session.getTriggerSectionDraft(quest, "ProgressOn");
  if (!branchProgressOn.filters.some((f) => f.present)) {
    errors.push("Quest has no ProgressOn triggers");
  }

  return errors;
}
