import type { WorkflowProjectItem, WorkflowReferenceIssue } from '../../studio-server-shared/workflow-types';
import type { useWorkflowReferenceRecovery } from './useWorkflowReferenceRecovery';
import { getWorkflowReferenceProjectId } from './workflowProjectPublicationStatus';

const descriptions: Record<WorkflowReferenceIssue['code'], string> = {
  'missing-library-id': 'A library node has no selected definition.',
  'missing-library-definition':
    'The saved project is missing this library definition. It cannot be reconstructed from the remaining file.',
  'invalid-library-definition': 'The saved library definition is invalid.',
  'invalid-target': 'This reference has an invalid project or graph selection.',
  'missing-target-project': 'The referenced project is unavailable.',
  'invalid-artifact': 'The saved project could not be decoded or inspected.',
  'identity-mismatch': 'The saved artifact does not match this project identity.',
  'unreadable-artifact': 'The saved artifact could not be read or verified.',
  'output-limit': 'The result exceeded the bounded inspection size.',
  'work-limit': 'Further inspection was deferred by a work limit.',
  'unsupported-format': 'This metadata was written by a newer reference extractor.',
  'missing-summary': 'Reference metadata is missing.',
  'incomplete-summary': 'Some references could not be extracted from the saved project.',
  'release-unavailable':
    'Captured release metadata is unavailable. Reading the current draft cannot reconstruct that release.',
};
export function WorkflowReferenceDiagnostics({
  recovery,
  projects,
  onOpen,
  showDetails = true,
  showRecheck = true,
}: {
  recovery: ReturnType<typeof useWorkflowReferenceRecovery>;
  projects: WorkflowProjectItem[];
  onOpen(project: WorkflowProjectItem): void;
  showDetails?: boolean;
  showRecheck?: boolean;
}) {
  const byId = new Map(projects.map((p) => [getWorkflowReferenceProjectId(p), p]));
  return (
    <section className="connections-notice workflow-reference-diagnostics" aria-label="Reference diagnostics">
      {recovery.checking && <div role="status">Checking missing references…</div>}
      {recovery.error && <div role="status">{recovery.error}</div>}
      {!recovery.available && (
        <div>
          {recovery.unavailabilityReason === 'separate-control-required'
            ? 'Automatic inspection requires an available separate control service.'
            : recovery.unavailabilityReason === 'not-enabled'
              ? 'Automatic reference inspection is not enabled on this server.'
              : 'Automatic reference inspection is unavailable. Known metadata is still shown.'}
        </div>
      )}
      {recovery.metadataUnavailable && (
        <button type="button" onClick={recovery.refreshMetadata}>
          Refresh reference metadata
        </button>
      )}
      {(recovery.status === 'busy' || recovery.status === 'cooldown') && (
        <div>
          Reference checking is busy. {showRecheck ? 'Check again later.' : 'Known connections are still shown.'}
        </div>
      )}
      {recovery.status === 'unavailable' && <div>Bounded reference inspection is unavailable.</div>}
      {recovery.status === 'changed' && (
        <div>The project selection changed during inspection. Current metadata has been refreshed.</div>
      )}
      {!!recovery.remaining && <div>Further sources remain unverified; this check stopped at its work limit.</div>}
      {showDetails && (
        <details style={{ maxHeight: '32vh', overflowY: 'auto' }}>
          <summary>Reference details</summary>
          {!recovery.sources.length && <p>No additional project details are available from this check.</p>}
          {recovery.sources.map((source) => {
            const project = byId.get(source.projectId);
            return (
              <article key={`${source.projectId}:${source.revisionId}`} className="workflow-project-bundle-card">
                <div className="workflow-reference-project-heading">
                  <div>
                    <h4>{project?.name ?? source.projectId}</h4>
                    {project && <p>{project.relativePath.replace(/\.rivet-project$/i, '')}</p>}
                    <p>
                      {source.role === 'publication' ? 'Inspected publication/dependency revision' : 'Saved revision'}:{' '}
                      {source.revisionId}
                    </p>
                  </div>
                  {project && (
                    <button type="button" onClick={() => onOpen(project)}>
                      Open project
                    </button>
                  )}
                </div>
                {source.role === 'publication' && (
                  <p>Open project shows current Saved latest, not this inspected publication.</p>
                )}
                <ul>
                  {source.issues.map((issue, index) => (
                    <li key={index}>
                      {[issue.graphName ?? issue.graphId, issue.nodeTitle ?? issue.nodeId].filter(Boolean).join(' / ')}
                      {(issue.graphId || issue.nodeId) && ': '}
                      {descriptions[issue.code]}
                      {issue.targetProjectId && ` (${issue.targetProjectId})`}
                    </li>
                  ))}
                </ul>
                {source.truncated && <p>Further locations were omitted by the result limit.</p>}
                {!source.complete && (
                  <p>Unverified references from this project could connect it to other projects in this view.</p>
                )}
              </article>
            );
          })}
        </details>
      )}
      {showRecheck && recovery.available && (
        <button type="button" disabled={recovery.checking} onClick={recovery.checkAgain}>
          Check again
        </button>
      )}
    </section>
  );
}
