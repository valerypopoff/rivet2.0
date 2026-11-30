import {
  getSubgraphProjectKey,
  type ChartNode,
  type GraphId,
  type NodeGraph,
  type Project,
  type SubGraphNode,
} from '@valerypopoff/rivet2-core';
import type { SubgraphProjectCatalogProvider } from '../providers/ProvidersContext.js';
import { getUniqueGraphEntriesById } from './graphSearch.js';

export type SubgraphSearchTarget = {
  key: string;
  target: Parameters<SubgraphProjectCatalogProvider['preview']>[0];
};

type SubgraphSearchProject = Pick<Project, 'metadata'> & {
  graphs: Record<GraphId, Pick<NodeGraph, 'metadata'>>;
};

export function subgraphSearchKey(node: SubGraphNode, graphId: GraphId, historical: boolean): string {
  const target = { projectId: node.data.targetProjectId!, version: node.data.targetVersion ?? 'latest' };
  return historical
    ? JSON.stringify([graphId, node.id, target.projectId, target.version, node.data.graphId])
    : getSubgraphProjectKey(target);
}

export function collectSubgraphSearchTargets(
  graphs: Record<GraphId, NodeGraph>,
  callerProjectId: Project['metadata']['id'],
  historical: boolean,
): SubgraphSearchTarget[] {
  const targets = new Map<string, SubgraphSearchTarget>();
  for (const { graphId, graph } of getUniqueGraphEntriesById(graphs)) {
    for (const node of graph.nodes) {
      if (node.type !== 'subGraph') continue;
      const subgraph = node as SubGraphNode;
      if (!subgraph.data.targetProjectId || !subgraph.data.graphId) continue;
      const key = subgraphSearchKey(subgraph, graphId, historical);
      if (!targets.has(key))
        targets.set(key, {
          key,
          target: {
            projectId: subgraph.data.targetProjectId,
            version: subgraph.data.targetVersion ?? 'latest',
            callerProjectId,
            ...(historical
              ? {
                  sourceGraphId: graphId,
                  sourceNodeId: node.id,
                  targetGraphId: subgraph.data.graphId,
                }
              : {}),
          },
        });
    }
  }
  return [...targets.values()].sort((left, right) => left.key.localeCompare(right.key));
}

/** Search display names only; IDs and execution bindings remain unchanged. */
export function subgraphSearchText(
  node: ChartNode,
  ownProject: Pick<Project, 'metadata' | 'graphs'>,
  target?: SubgraphSearchProject,
): string {
  if (node.type !== 'subGraph') return '';
  const subgraph = node as SubGraphNode;
  if (!subgraph.data.graphId) return '';
  const project = subgraph.data.targetProjectId ? target : ownProject;
  if (!project || (subgraph.data.targetProjectId && project.metadata.id !== subgraph.data.targetProjectId)) return '';
  return [project.metadata.title, project.graphs[subgraph.data.graphId]?.metadata?.name].filter(Boolean).join(' / ');
}

/** Only the requested direct targets, with two reads at most and no retries. */
export async function loadSubgraphSearchTargets(
  targets: readonly SubgraphSearchTarget[],
  catalog: Pick<SubgraphProjectCatalogProvider, 'preview'>,
  signal: AbortSignal,
) {
  const projects = new Map<string, SubgraphSearchProject>();
  let next = 0;
  let unavailable = false;
  await Promise.all(
    Array.from({ length: Math.min(2, targets.length) }, async () => {
      while (next < targets.length) {
        signal.throwIfAborted();
        const { key, target } = targets[next++]!;
        const readSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
        let abort!: () => void;
        const aborted = new Promise<never>((_resolve, reject) => {
          abort = () => reject(readSignal.reason);
          readSignal.addEventListener('abort', abort, { once: true });
        });
        try {
          const project = await Promise.race([catalog.preview(target, readSignal), aborted]);
          signal.throwIfAborted();
          if (project.metadata.id !== target.projectId) throw new Error('Subgraph project identity changed.');
          // Search does not retain node payloads, datasets or project globals.
          projects.set(key, {
            metadata: { id: project.metadata.id, title: project.metadata.title, description: '' },
            graphs: Object.fromEntries(
              Object.entries(project.graphs).map(([id, graph]) => [
                id,
                {
                  metadata: graph.metadata ? { id: graph.metadata.id, name: graph.metadata.name } : undefined,
                },
              ]),
            ),
          });
        } catch {
          signal.throwIfAborted();
          unavailable = true;
        } finally {
          readSignal.removeEventListener('abort', abort);
        }
      }
    }),
  );
  return { projects, unavailable };
}
