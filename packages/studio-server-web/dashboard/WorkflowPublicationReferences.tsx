import Button from '@atlaskit/button';
import ModalDialog, { ModalBody } from '@atlaskit/modal-dialog';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { getWorkflowReleaseSelectorLabel } from '../../studio-server-shared/workflow-types';
import type {
  WorkflowProjectItem,
  WorkflowReferenceOverview,
  WorkflowReleaseDependencyStatus,
} from '../../studio-server-shared/workflow-types';
import { fetchWorkflowReferenceOverview } from './workflowApi';
import { SegmentedControl, SegmentedControlButton } from './SegmentedControl';
import { useWorkflowReferenceRecovery } from './useWorkflowReferenceRecovery';
import { WorkflowReferenceDiagnostics } from './WorkflowReferenceDiagnostics';
import { overlayRecoveredReferences, type ReferenceRecoveryCache } from './workflowReferenceRecovery';
import {
  buildWorkflowPublicationReferences,
  getWorkflowProjectSummaryStatus,
  getWorkflowReferenceProjectId,
  hasSavedWorkflowDependencyChanges,
  type WorkflowProjectSummaryStatus,
} from './workflowProjectPublicationStatus';

const projectPath = (value: string) => value.replace(/\.rivet-project$/i, '');
const EMPTY_RECOVERY_CACHE: ReferenceRecoveryCache = new Map();
const NO_REFRESH = () => {};
type ReferenceDialog =
  | { callerId: string; endpointOnly?: boolean }
  | { projectId: string; view: 'contributes' | 'references' };
type ReferenceTarget = Pick<WorkflowReleaseDependencyStatus, 'projectId' | 'name' | 'relativePath'>;

function groupReferencesByBundle<T extends ReferenceTarget>(
  projects: readonly T[],
  sourceBundleId: WorkflowProjectItem['bundleId'],
  byId: ReadonlyMap<string, WorkflowProjectItem>,
) {
  const inBundle: T[] = [];
  const external: T[] = [];
  for (const project of projects) {
    const sameBundle = sourceBundleId && byId.get(project.projectId)?.bundleId === sourceBundleId;
    (sameBundle ? inBundle : external).push(project);
  }
  return [
    { title: 'In the same bundle', projects: inBundle },
    { title: 'External references', projects: external },
  ].filter((group) => group.projects.length > 0);
}

type ReferenceUI = ReturnType<typeof buildWorkflowPublicationReferences> & {
  checking: boolean;
  overview?: WorkflowReferenceOverview | null;
  recoveryCache: ReferenceRecoveryCache;
  refresh(): void;
  open(dialog: ReferenceDialog): void;
};

export const WorkflowPublicationReferenceContext = createContext<ReferenceUI | null>(null);
export const useWorkflowPublicationReferences = () => useContext(WorkflowPublicationReferenceContext);

export function useWorkflowReferenceOverview(projects: WorkflowProjectItem[], treeGeneration: unknown) {
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((n) => n + 1), []);
  const recoveryCache = useRef<ReferenceRecoveryCache>(new Map()).current;
  const [response, setResponse] = useState<{
    generation: unknown;
    reload: number;
    failed?: boolean;
    overview?: WorkflowReferenceOverview | null;
  }>();
  const [dialog, setDialog] = useState<ReferenceDialog | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetchWorkflowReferenceOverview(controller.signal).then(
      (overview) => {
        if (!controller.signal.aborted) setResponse({ generation: treeGeneration, reload, overview });
      },
      () => {
        if (!controller.signal.aborted)
          setResponse((previous) => ({
            generation: treeGeneration,
            reload,
            failed: true,
            overview: previous?.overview,
          }));
      },
    );
    return () => controller.abort();
  }, [treeGeneration, reload]);
  // Keep accepted reference indicators visible while a background read replaces them.
  const overview = response?.overview;
  const displayOverview = useMemo(
    () =>
      response?.failed && overview
        ? {
            ...overview,
            complete: false,
            publicationsComplete: false,
            endpoints: overview.endpoints.map((entry) => ({
              ...entry,
              coverage: 'project-only' as const,
              referenceCoverage: 'project-only' as const,
              canCaptureRelease: false,
            })),
            webApps: overview.webApps?.map((entry) => ({ ...entry, coverage: 'project-only' as const })),
          }
        : overview,
    [overview, response?.failed],
  );
  const checking = response?.generation !== treeGeneration || response?.reload !== reload;
  const incomplete = !checking && (response?.failed || overview === undefined || overview?.complete === false);
  const value = useMemo<ReferenceUI>(
    () => ({
      ...buildWorkflowPublicationReferences(projects, displayOverview, incomplete),
      checking,
      overview: response?.failed ? undefined : overview,
      refresh,
      recoveryCache,
      open: setDialog,
    }),
    [projects, overview, displayOverview, checking, incomplete, refresh, recoveryCache, response?.failed],
  );
  return { value, dialog, close: () => setDialog(null) };
}

export function WorkflowPublicationStatusText({
  project,
  status,
  onOpenReferences,
  endpointOnly = false,
}: {
  project: WorkflowProjectItem;
  status: WorkflowProjectSummaryStatus;
  onOpenReferences?: () => void;
  endpointOnly?: boolean;
}) {
  const context = useWorkflowPublicationReferences();
  const id = getWorkflowReferenceProjectId(project);
  const referenceLink = (text: string) =>
    context ? (
      <button
        className="publication-reference-link"
        type="button"
        aria-haspopup="dialog"
        title="Changes in referenced projects"
        onClick={() => {
          context.open({ callerId: id, endpointOnly });
          onOpenReferences?.();
        }}
      >
        {text}
      </button>
    ) : (
      text
    );
  // Unavailable dependencies still need diagnostics even though they are not
  // counted as confirmed changes in the normal reference-count label.
  const changes = endpointOnly ? context?.changedByEndpoint : context?.changedByCaller;
  const unavailableOnly = !status.referenceText && Boolean(changes?.get(id)?.length);
  return (
    <span className="publication-status-text">
      {unavailableOnly ? referenceLink(status.text) : status.text}
      {status.referenceText ? (
        <>
          {' '}
          <span className="publication-status-reference">in {referenceLink(status.referenceText)}</span>
        </>
      ) : null}
    </span>
  );
}

export function WorkflowReferenceDetailsModal({
  dialog,
  projects,
  onOpen,
  onClose: finishClose,
}: {
  dialog: ReferenceDialog;
  projects: WorkflowProjectItem[];
  onOpen(project: WorkflowProjectItem): void;
  onClose(): void;
}) {
  const context = useWorkflowPublicationReferences();
  const byId = new Map(projects.map((project) => [getWorkflowReferenceProjectId(project), project]));
  const relationshipId = 'projectId' in dialog ? dialog.projectId : undefined;
  const relationshipProject = relationshipId ? byId.get(relationshipId) : undefined;
  const showingContributions = 'projectId' in dialog && dialog.view === 'contributes';
  const showingReferences = 'projectId' in dialog && dialog.view === 'references';
  const originalSavedReferences = relationshipId ? context?.savedReferencesByProject.get(relationshipId) : undefined;
  const recovery = useWorkflowReferenceRecovery({
    scope:
      relationshipId && relationshipProject
        ? showingContributions
          ? { kind: 'contributes', projectId: relationshipId }
          : relationshipProject.revisionId
            ? { kind: 'references', projectId: relationshipId, revisionId: relationshipProject.revisionId }
            : undefined
        : undefined,
    overview: context?.overview,
    checking: context?.checking ?? true,
    needed: showingContributions
      ? !!context?.isContributionListIncomplete(relationshipId!)
      : !originalSavedReferences?.complete,
    projects,
    cache: context?.recoveryCache ?? EMPTY_RECOVERY_CACHE,
    refresh: context?.refresh ?? NO_REFRESH,
  });
  const onClose = () => {
    recovery.cancel();
    finishClose();
  };
  const recoveredSaved = overlayRecoveredReferences(
    context?.savedReferencesByProject ?? new Map(),
    recovery.sources,
    projects,
  );
  const savedReferences = relationshipId ? recoveredSaved.get(relationshipId) : undefined;
  const referencedProjects = savedReferences?.projects.toSorted(
    (left, right) =>
      (byId.get(left.projectId)?.name ?? left.name).localeCompare(byId.get(right.projectId)?.name ?? right.name) ||
      left.projectId.localeCompare(right.projectId),
  );
  const title = relationshipId
    ? `${relationshipProject?.name ?? 'This project'}: project relationships`
    : 'Changes in referenced projects';
  const endpointOnly = 'callerId' in dialog && dialog.endpointOnly;
  const unverified = endpointOnly ? context?.unverifiedByEndpoint : context?.unverifiedByCaller;
  const changes = endpointOnly ? context?.changedByEndpoint : context?.changedByCaller;
  const callerUnverified = 'callerId' in dialog && unverified?.has(dialog.callerId);
  const changedDependencies =
    'callerId' in dialog
      ? changes?.get(dialog.callerId) ?? (context?.checking || callerUnverified ? undefined : [])
      : undefined;
  const contributingProjects = relationshipId
    ? [...(context?.callersByDependency.get(relationshipId) ?? [])]
        .flatMap((id) => {
          const project = byId.get(id);
          return project ? [project] : [];
        })
        .sort(
          (left, right) => left.name.localeCompare(right.name) || left.relativePath.localeCompare(right.relativePath),
        )
    : undefined;
  const loading = showingContributions
    ? !context || (context.checking && !contributingProjects?.length)
    : showingReferences
      ? !savedReferences && !!context?.checking
      : !changedDependencies;
  const callerBundleId = 'callerId' in dialog ? byId.get(dialog.callerId)?.bundleId : undefined;
  const changedGroups = groupReferencesByBundle(changedDependencies ?? [], callerBundleId, byId);
  const referencedGroups = groupReferencesByBundle(referencedProjects ?? [], relationshipProject?.bundleId, byId);
  const contributionCount = relationshipId ? context?.callersByDependency.get(relationshipId)?.size ?? 0 : 0;
  const contributionIncomplete = !!relationshipId && context?.isContributionListIncomplete(relationshipId);
  const contributionLabel =
    !context || (context.checking && contributionCount === 0)
      ? '…'
      : contributionIncomplete && contributionCount === 0
        ? 'unavailable'
        : contributionCount;
  const referenceCount =
    savedReferences && (savedReferences.complete || savedReferences.projects.length > 0)
      ? savedReferences.projects.length
      : context?.checking
        ? '…'
        : 'unavailable';

  const renderProjectHeading = (item: ReferenceTarget) => {
    const live = item.relativePath ? byId.get(item.projectId) : undefined;
    const relativePath = live?.relativePath ?? item.relativePath;
    const status = relationshipId && live ? getWorkflowProjectSummaryStatus(live, context) : null;
    const statusClass = status?.contributionOnly
      ? `contribution ${status.tone === 'published' ? 'published' : 'changed'}`
      : status?.tone;
    return (
      <div key={item.projectId} className="workflow-reference-project-heading">
        <div>
          <h4>{live?.name ?? item.name}</h4>
          {status && status.tone !== 'unpublished' && (
            <span className={`project-status-badge ${statusClass}`}>
              {status.text}
              {status.referenceText ? ` in ${status.referenceText}` : null}
              {status.secondaryContribution ? ` and ${status.secondaryContribution.label.toLowerCase()}` : null}
            </span>
          )}
          <p className="project-settings-help">{relativePath ? projectPath(relativePath) : 'Project unavailable'}</p>
        </div>
        {live && (
          <Button
            className="workflow-project-bundle-action button-size-l"
            onClick={() => {
              onClose();
              onOpen(live);
            }}
          >
            Open project
          </Button>
        )}
      </div>
    );
  };

  return (
    <ModalDialog testId="workflow-reference-details-modal" label={title} onClose={onClose}>
      <ModalBody>
        <div className="project-settings-modal-shell workflow-project-bundle-shell">
          <div className="project-settings-modal-header-row">
            <div className="project-settings-modal-title workflow-reference-details-title">{title}</div>
            <button
              className="project-settings-close-button"
              type="button"
              onClick={onClose}
              aria-label="Close reference details"
            >
              ×
            </button>
          </div>
          <div className="project-settings-modal-content workflow-project-bundle-content">
            {relationshipId && (
              <SegmentedControl label="Project relationships" className="workflow-project-relationship-switcher">
                <SegmentedControlButton
                  selected={showingContributions}
                  onClick={() => {
                    recovery.cancel();
                    context?.open({ projectId: relationshipId, view: 'contributes' });
                  }}
                >
                  Contributes to {contributionLabel}
                </SegmentedControlButton>
                <SegmentedControlButton
                  selected={showingReferences}
                  onClick={() => {
                    recovery.cancel();
                    context?.open({ projectId: relationshipId, view: 'references' });
                  }}
                >
                  References {referenceCount}
                </SegmentedControlButton>
              </SegmentedControl>
            )}
            {showingReferences && (
              <>
                <p className="project-settings-help">
                  Direct references in the Saved latest version of{' '}
                  <strong>{relationshipProject?.name ?? 'this project'}</strong>, including unpublished work.
                </p>
                {!loading && !savedReferences && <div role="status">Saved project references are unavailable.</div>}
                {savedReferences && !savedReferences.complete && (
                  <div role="status">Some saved references could not be verified. This list may be incomplete.</div>
                )}
              </>
            )}
            {showingContributions && (
              <>
                <p className="project-settings-help">
                  Projects whose published endpoints or web apps use{' '}
                  <strong>{relationshipProject?.name ?? 'this project'}</strong>, directly or through other projects.
                </p>
                {contributionIncomplete && (
                  <div role="status">
                    Some publication references could not be verified. This list may be incomplete.
                  </div>
                )}
              </>
            )}
            {relationshipId && (showingContributions ? contributionIncomplete : !savedReferences?.complete) && (
              <WorkflowReferenceDiagnostics
                recovery={recovery}
                projects={projects}
                onOpen={(project) => {
                  onClose();
                  onOpen(project);
                }}
              />
            )}
            {loading && (
              <div role="status">{callerUnverified ? 'Dependency status is unavailable.' : 'Checking references…'}</div>
            )}
            {callerUnverified && !loading && <div role="status">Some dependency references could not be verified.</div>}
            {changedDependencies?.length === 0 && <div>No changed referenced projects.</div>}
            {showingContributions && contributingProjects?.length === 0 && !loading && (
              <div>No published projects are currently known to use this project.</div>
            )}
            {showingContributions && contributingProjects && contributingProjects.length > 0 && (
              <section className="workflow-changed-reference-group">
                {contributingProjects.map((project) => (
                  <article key={getWorkflowReferenceProjectId(project)} className="workflow-project-bundle-card">
                    {renderProjectHeading({
                      projectId: getWorkflowReferenceProjectId(project),
                      name: project.name,
                      relativePath: project.relativePath,
                    })}
                  </article>
                ))}
              </section>
            )}
            {showingReferences && referencedProjects?.length === 0 && savedReferences?.complete && (
              <div>No referenced projects.</div>
            )}
            {showingReferences &&
              referencedGroups.map((group) => (
                <section key={group.title} className="workflow-changed-reference-group">
                  <h3>{group.title}</h3>
                  {group.projects.map((project) => (
                    <article key={project.projectId} className="workflow-project-bundle-card">
                      {renderProjectHeading(project)}
                    </article>
                  ))}
                </section>
              ))}
            {changedGroups.map((group) => (
              <section key={group.title} className="workflow-changed-reference-group">
                <h3>{group.title}</h3>
                {group.projects.map((item) => (
                  <article key={item.projectId} className="workflow-project-bundle-card">
                    {renderProjectHeading(item)}
                    {hasSavedWorkflowDependencyChanges(item) && <div>Saved revision changed</div>}
                    {item.unavailable && <div>Selected revision unavailable</div>}
                    {item.revisions?.map((revision) => (
                      <div key={revision.selector} className="workflow-reference-use">
                        <strong>{getWorkflowReleaseSelectorLabel(revision.selector)}</strong>
                        <div>
                          Active revision{' '}
                          <code title={revision.activeRevisionId}>{revision.activeRevisionId.slice(0, 8)}</code>
                        </div>
                        <div>
                          Saved selection{' '}
                          {revision.savedRevisionId ? (
                            <code title={revision.savedRevisionId}>{revision.savedRevisionId.slice(0, 8)}</code>
                          ) : (
                            'Unavailable'
                          )}
                        </div>
                      </div>
                    ))}
                  </article>
                ))}
              </section>
            ))}
          </div>
        </div>
      </ModalBody>
    </ModalDialog>
  );
}
