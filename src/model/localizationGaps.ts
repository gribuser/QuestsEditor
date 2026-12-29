import type { QuestDefinition } from "../lua/types";
import type { DraftSession } from "./draftStore";

export interface LocalizationLangRef {
  id: string;
  label: string;
}

export function collectQuestLocalizationTokens(q: QuestDefinition, session: DraftSession): string[] {
  const tokens = new Set<string>();
  const titleTok = session.getTitleTokenDraft(q).trim();
  if (titleTok) {
    tokens.add(titleTok);
  }
  const drafts = session.getStageDrafts(q);
  q.stages.forEach((st, i) => {
    if (session.isStageRemoved(q, st.index)) {
      return;
    }
    const d = drafts[i];
    if (!d) {
      return;
    }
    if (d.hintPresent && d.hintTokenText.trim()) {
      tokens.add(d.hintTokenText.trim());
    }
    for (const rd of d.dialogue) {
      if (rd.present && rd.tokenText.trim()) {
        tokens.add(rd.tokenText.trim());
      }
    }
  });
  return [...tokens];
}

export function missingLanguagesForTokens(
  tokens: Iterable<string>,
  langs: readonly LocalizationLangRef[],
  getText: (langId: string, token: string) => string,
): string[] {
  const uniq = [...new Set([...tokens].map((t) => t.trim()).filter((t) => t.length > 0))];
  if (uniq.length === 0) {
    return [];
  }
  const missing: string[] = [];
  for (const lang of langs) {
    if (uniq.some((tok) => getText(lang.id, tok).trim() === "")) {
      missing.push(lang.label);
    }
  }
  return missing;
}
