import type { GraphId } from '@valerypopoff/rivet2-core';
import { useAtomValue } from 'jotai';
import { projectState } from '../state/savedGraphs.js';
import type { GraphBuilderPreview, GraphBuilderSessionViewState } from '../features/graphBuilder/sessionController.js';
import type { GraphDiagnostic } from '../domain/graphBuilder/index.js';

export function GraphBuilderDiagnostics({
  diagnostics,
  preview,
}: {
  diagnostics: readonly GraphDiagnostic[];
  preview?: GraphBuilderPreview;
}) {
  const { graphs } = useAtomValue(projectState);
  const changes = preview?.delta.graphDeltas;
  const graphName = (id: string) =>
    changes?.find((change) => change.graphId === id)?.graphName || graphs[id as GraphId]?.metadata?.name || id;
  if (!diagnostics.length) return null;
  return (
    <ul className="graph-builder-session-diagnostics">
      {diagnostics.map((diagnostic) => (
        <li className={`graph-builder-session-diagnostic-${diagnostic.severity}`} key={diagnostic.diagnosticKey}>
          {diagnostic.graphId && (changes?.length !== 1 || changes[0]?.graphId !== diagnostic.graphId) && (
            <code title={diagnostic.graphId}>{graphName(diagnostic.graphId)} · </code>
          )}
          {diagnostic.nodeId && <code>{diagnostic.nodeId} </code>}
          {diagnostic.message}
        </li>
      ))}
    </ul>
  );
}

export function terminalHeading(status: GraphBuilderSessionViewState['status']): string {
  switch (status) {
    case 'committed':
      return 'Graph change applied';
    case 'no-change':
      return 'No graph change needed';
    case 'cannot-complete':
      return 'Request cannot be completed';
    case 'discarded':
      return 'Draft discarded';
    case 'canceled':
      return 'Generation canceled';
    case 'failed':
      return 'Graph Builder stopped';
    case 'budget-exhausted':
      return 'Graph Builder budget exhausted';
    case 'conflicted':
      return 'The project changed';
    case 'expired':
      return 'Graph Builder session expired';
    default:
      return 'Graph Builder';
  }
}

export function terminalMessage(result: Extract<GraphBuilderSessionViewState, { result: unknown }>['result']): string {
  switch (result.status) {
    case 'committed':
    case 'no-change':
      return result.summary;
    case 'cannot-complete':
      return result.reason;
    case 'discarded':
      return result.summary ?? 'The private draft was discarded without changing the project.';
    case 'canceled':
      return 'The private draft was discarded without changing the project.';
    case 'failed':
      return result.failure.userMessage;
    case 'budget-exhausted':
      return 'No changes were applied. Start over to approve a fresh session budget.';
    case 'conflicted':
      return 'The live project changed while the draft was being prepared. Start over from the current graph.';
    case 'expired':
      return 'The private draft expired without changing the project.';
  }
}
