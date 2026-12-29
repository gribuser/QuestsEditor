import type { QuestDefinition, QuestTriggerInfo, StartedOnLink } from "../lua/types";

export interface QuestCardModel {
  id: string;
  name: string;
  title: string | null;
  titleToken: string | null;
  sourcePath: string;
  startedOn: StartedOnLink[];
  startedTriggers: QuestTriggerInfo[];
  progressTriggers: QuestTriggerInfo[];
}

export interface QuestEdgeModel {
  id: string;
  from: string;
  to: string;
  label: string;
  expectedStates: number[];
}

export interface QuestGraphModel {
  nodes: QuestCardModel[];
  edges: QuestEdgeModel[];
  missingTargets: Array<{ to: string; target: string; states: string }>;
}

export function buildQuestGraph(quests: QuestDefinition[], csvTexts: Map<string, string>): QuestGraphModel {
  const sortedQuests = [...quests].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  const byId = new Map(sortedQuests.map((q) => [q.id, q]));

  const nodes: QuestCardModel[] = sortedQuests.map((q) => ({
    id: q.id,
    name: q.name,
    title: q.titleToken ? csvTexts.get(q.titleToken) ?? null : null,
    titleToken: q.titleToken,
    sourcePath: q.sourcePath,
    startedOn: q.startedOnGameProgress,
    startedTriggers: q.startedOnTriggers,
    progressTriggers: q.progressOnTriggers,
  }));

  const edges: QuestEdgeModel[] = [];
  const missingTargets: Array<{ to: string; target: string; states: string }> = [];
  const seenEdges = new Set<string>();

  for (const q of sortedQuests) {
    for (const link of q.startedOnGameProgress) {
      if (!byId.has(link.target)) {
        missingTargets.push({ to: q.id, target: link.target, states: link.statesSource });
        continue;
      }
      if (link.target === q.id) {
        continue;
      }
      const id = `${link.target}->${q.id}`;
      if (seenEdges.has(id)) {
        continue;
      }
      seenEdges.add(id);
      edges.push({
        id,
        from: link.target,
        to: q.id,
        label: link.expectedStates.map((s) => String(s)).join(", ") || link.statesSource,
        expectedStates: link.expectedStates,
      });
    }
  }

  edges.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  return { nodes, edges, missingTargets };
}
