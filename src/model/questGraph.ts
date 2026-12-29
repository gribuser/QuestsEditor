import type { QuestDefinition, QuestTriggerInfo, StartedOnLink } from "../lua/types";

export const BOOTSTRAP_ID = "Bootstrap";

export interface QuestCardModel {
  id: string;
  name: string;
  title: string | null;
  titleToken: string | null;
  sourcePath: string;
  startedOn: StartedOnLink[];
  startedTriggers: QuestTriggerInfo[];
  progressTriggers: QuestTriggerInfo[];
  replicas: string[];
  isRoot?: boolean;
}

export function stripMarkupTags(text: string): string {
  return text.replace(/\\n/g, " ").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
}

export function buildReplicaLines(tokens: string[], getText: (token: string) => string): string[] {
  return tokens.map((t) => stripMarkupTags(getText(t))).filter((s) => s.length > 0);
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
  const sortedQuests = quests
    .filter((q) => q.id !== BOOTSTRAP_ID)
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));

  const rootNode: QuestCardModel = {
    id: BOOTSTRAP_ID,
    name: BOOTSTRAP_ID,
    title: BOOTSTRAP_ID,
    titleToken: null,
    sourcePath: "Built-in root",
    startedOn: [],
    startedTriggers: [],
    progressTriggers: [],
    replicas: [],
    isRoot: true,
  };

  const nodes: QuestCardModel[] = [
    rootNode,
    ...sortedQuests.map((q): QuestCardModel => ({
    id: q.id,
    name: q.name,
    title: q.titleToken ? csvTexts.get(q.titleToken) ?? null : null,
    titleToken: q.titleToken,
    sourcePath: q.sourcePath,
    startedOn: q.startedOnGameProgress,
    startedTriggers: q.startedOnTriggers,
    progressTriggers: q.progressOnTriggers,
    replicas: q.stages.flatMap((s) =>
      (s.dialogue ?? [])
        .map((d) => (d.token ? stripMarkupTags(csvTexts.get(d.token) ?? d.token) : ""))
        .filter((s) => s.length > 0),
    ),
  }))];

  const byId = new Map(nodes.map((n) => [n.id, n]));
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
        label:
          link.expectedStates.length > 0
            ? link.expectedStates
                .filter((s) => s >= 0)
                .map((s) => String(s))
                .join(", ")
            : link.statesSource.trim() === "-1"
              ? ""
              : link.statesSource,
        expectedStates: link.expectedStates,
      });
    }
  }

  edges.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  return { nodes, edges, missingTargets };
}
