import {
  getAggregateWorkflowProjectStatus,
  type WorkflowReferenceOverview,
  type WorkflowReleaseDependencyStatus,
} from '../../studio-server-shared/workflow-types';
import type { WorkflowProjectItem, WorkflowProjectStatus } from './types';
import { getWorkflowProjectStatusLabel } from './projectSettingsForm';

export type WorkflowPublicationReferenceChanges = {
  changedByCaller: ReadonlyMap<string, readonly WorkflowReleaseDependencyStatus[]>;
  changedByEndpoint?: ReadonlyMap<string, readonly WorkflowReleaseDependencyStatus[]>;
  changedByWebApp?: ReadonlyMap<string, ReadonlyMap<string, readonly WorkflowReleaseDependencyStatus[]>>;
};

export type WorkflowPublicationDependencyChange = WorkflowReleaseDependencyStatus & {
  /** A saved revision difference must survive other unavailable selections. */
  hasSavedRevisionChanges?: boolean;
};

export const hasSavedWorkflowDependencyChanges = (dependency: WorkflowPublicationDependencyChange) =>
  dependency.hasSavedRevisionChanges ??
  (dependency.changed &&
    (!dependency.unavailable ||
      (dependency.revisions ?? []).some(
        (revision) => revision.savedRevisionId !== null && revision.savedRevisionId !== revision.activeRevisionId,
      )));

export const getWorkflowReferenceProjectId = (project: WorkflowProjectItem) => project.projectMetadataId ?? project.id;

const CONTRIBUTION_STATUS_LABELS = {
  published: 'Contributes to published',
  changed: 'Contributes to unpublished changes',
} as const;

export function getWorkflowProjectContribution(
  project: WorkflowProjectItem,
  references?: { markerByProject: ReadonlyMap<string, keyof typeof CONTRIBUTION_STATUS_LABELS> } | null,
) {
  const status = references?.markerByProject.get(getWorkflowReferenceProjectId(project));
  return status ? { status, label: CONTRIBUTION_STATUS_LABELS[status] } : null;
}

export function getWorkflowProjectEndpointStatus(
  project: WorkflowProjectItem,
  references?: WorkflowPublicationReferenceChanges | null,
): WorkflowProjectStatus {
  const { status } = project.settings;
  return status === 'published' &&
    (references?.changedByEndpoint ?? references?.changedByCaller)?.has(getWorkflowReferenceProjectId(project))
    ? 'unpublished_changes'
    : status;
}

export function getWorkflowProjectPublicationStatus(
  project: WorkflowProjectItem,
  references?: WorkflowPublicationReferenceChanges | null,
): WorkflowProjectStatus {
  const endpointStatus = getWorkflowProjectEndpointStatus(project, references);
  if (endpointStatus !== project.settings.status) return endpointStatus;
  const aggregate =
    project.settings.publicationStatus ??
    getAggregateWorkflowProjectStatus(
      endpointStatus,
      (project.settings.publishedWebApps ?? []).map((app) => app.status ?? 'published'),
    );
  return aggregate === 'published' && references?.changedByCaller.has(getWorkflowReferenceProjectId(project))
    ? 'unpublished_changes'
    : aggregate;
}

export function getWorkflowProjectDotStatus(
  project: WorkflowProjectItem,
  references?: WorkflowPublicationReferenceChanges | null,
): WorkflowProjectStatus | null {
  const status = getWorkflowProjectPublicationStatus(project, references);
  return status === 'unpublished' ? null : status;
}

export function buildWorkflowPublicationReferences(
  projects: readonly WorkflowProjectItem[],
  overview: WorkflowReferenceOverview | null | undefined,
  incomplete: boolean,
) {
  const byProject = new Map(projects.map((project) => [getWorkflowReferenceProjectId(project), project]));
  const changedProjectsByCaller = new Map<string, Map<string, WorkflowPublicationDependencyChange>>();
  const changedByEndpoint = new Map<string, WorkflowReleaseDependencyStatus[]>();
  const changedByWebApp = new Map<string, Map<string, WorkflowReleaseDependencyStatus[]>>();
  const unverifiedByCaller = new Set<string>();
  const unverifiedByEndpoint = new Set<string>();
  const canCaptureRelease = new Set<string>();
  const markerByProject = new Map<string, 'changed' | 'published'>();
  const callersByDependency = new Map<string, Set<string>>();
  const savedReferencesByProject = new Map(
    (overview?.savedProjects ?? []).flatMap((saved) => {
      const owner = byProject.get(saved.projectId);
      if (!owner || (owner.revisionId ?? null) !== saved.revisionId) return [];
      return [
        [
          saved.projectId,
          { ...saved, projects: [...new Map(saved.projects.map((item) => [item.projectId, item])).values()] },
        ] as const,
      ];
    }),
  );
  const checkedEndpoints = new Set<string>();
  const checkedWebApps = new Set<string>();
  const incompleteContributionCallers = new Set<string>();
  let contributionInventoryIncomplete =
    !overview || ((incomplete || !overview.complete) && overview.publicationsComplete !== true);
  const addPublication = (publication: WorkflowReferenceOverview['endpoints'][number]) => {
    const changed: WorkflowReleaseDependencyStatus[] = [];
    for (const dependency of publication.dependencies) {
      if (dependency.projectId !== publication.projectId) {
        const callers = callersByDependency.get(dependency.projectId) ?? new Set<string>();
        callers.add(publication.projectId);
        callersByDependency.set(dependency.projectId, callers);
      }
      if (dependency.changed) {
        changed.push(dependency);
        markerByProject.set(dependency.projectId, 'changed');
      } else if (
        (publication.referenceCoverage ?? publication.coverage) === 'complete' &&
        !markerByProject.has(dependency.projectId)
      ) {
        markerByProject.set(dependency.projectId, 'published');
      }
    }
    if (changed.length) {
      const combined =
        changedProjectsByCaller.get(publication.projectId) ?? new Map<string, WorkflowPublicationDependencyChange>();
      for (const dependency of changed) {
        const existing = combined.get(dependency.projectId);
        combined.set(dependency.projectId, {
          ...(existing ?? dependency),
          unavailable: !!existing?.unavailable || dependency.unavailable,
          hasSavedRevisionChanges:
            (existing ? hasSavedWorkflowDependencyChanges(existing) : false) ||
            hasSavedWorkflowDependencyChanges(dependency),
          ...(dependency.revisions ? { revisions: [...(existing?.revisions ?? []), ...dependency.revisions] } : {}),
        });
      }
      changedProjectsByCaller.set(publication.projectId, combined);
    }
    if (publication.coverage === 'project-only') unverifiedByCaller.add(publication.projectId);
    return changed;
  };
  for (const endpoint of overview?.endpoints ?? []) {
    const owner = byProject.get(endpoint.projectId);
    if (!owner || owner.settings.status === 'unpublished') continue;
    checkedEndpoints.add(endpoint.projectId);
    if ((endpoint.referenceCoverage ?? endpoint.coverage) !== 'complete')
      incompleteContributionCallers.add(endpoint.projectId);
    const changed = addPublication(endpoint);
    if (changed.length) changedByEndpoint.set(endpoint.projectId, changed);
    if (endpoint.coverage === 'project-only') unverifiedByEndpoint.add(endpoint.projectId);
    if (endpoint.canCaptureRelease) canCaptureRelease.add(endpoint.projectId);
  }
  for (const app of overview?.webApps ?? []) {
    const owner = byProject.get(app.projectId);
    if (!owner?.settings.publishedWebApps.some((item) => item.uiGraphId === app.uiGraphId)) continue;
    checkedWebApps.add(JSON.stringify([app.projectId, app.uiGraphId]));
    if (app.coverage !== 'complete') incompleteContributionCallers.add(app.projectId);
    const changed = addPublication(app);
    if (changed.length) {
      const apps = changedByWebApp.get(app.projectId) ?? new Map<string, WorkflowReleaseDependencyStatus[]>();
      apps.set(app.uiGraphId, changed);
      changedByWebApp.set(app.projectId, apps);
    }
  }
  for (const [id, project] of byProject) {
    if (project.settings.status !== 'unpublished' && !checkedEndpoints.has(id)) {
      contributionInventoryIncomplete = true;
      if (incomplete) {
        unverifiedByCaller.add(id);
        unverifiedByEndpoint.add(id);
      }
    }
    if (project.settings.publishedWebApps.some((app) => !checkedWebApps.has(JSON.stringify([id, app.uiGraphId])))) {
      contributionInventoryIncomplete = true;
      if (incomplete) unverifiedByCaller.add(id);
    }
  }
  return {
    byBundle: new Map(overview?.bundles.map((row) => [row.bundleId, row])),
    markerByProject,
    callersByDependency,
    savedReferencesByProject,
    // A partial caller already known to use this project cannot add another
    // distinct caller to its reverse list. Other partial callers still can.
    isContributionListIncomplete: (projectId: string) =>
      contributionInventoryIncomplete ||
      [...incompleteContributionCallers].some((caller) => !callersByDependency.get(projectId)?.has(caller)),
    changedByCaller: new Map([...changedProjectsByCaller].map(([id, projects]) => [id, [...projects.values()]])),
    changedByEndpoint,
    changedByWebApp,
    unverifiedByCaller,
    unverifiedByEndpoint,
    canCaptureRelease,
  };
}

export type WorkflowProjectSummaryStatus = {
  tone: WorkflowProjectStatus;
  text: string;
  referenceText: string | null;
  contributionOnly: boolean;
  secondaryContribution: ReturnType<typeof getWorkflowProjectContribution>;
  notice: string | null;
};

/** Describe saved changes here separately from changes in the captured dependencies. */
export function getWorkflowProjectSummaryStatus(
  project: WorkflowProjectItem,
  references?: ReturnType<typeof buildWorkflowPublicationReferences> | null,
  ownStatus: WorkflowProjectStatus = getWorkflowProjectPublicationStatus(project),
): WorkflowProjectSummaryStatus {
  const contribution = getWorkflowProjectContribution(project, references);
  const id = getWorkflowReferenceProjectId(project);
  const dependencies = references?.changedByCaller.get(id) ?? [];
  const changedCount = new Set(dependencies.filter(hasSavedWorkflowDependencyChanges).map((item) => item.projectId))
    .size;
  const unavailableCount = new Set(dependencies.filter((item) => item.unavailable).map((item) => item.projectId)).size;
  const ownChanges = ownStatus === 'unpublished_changes';
  const contributionOnly = ownStatus === 'unpublished' && contribution !== null;
  const notices: string[] = [];
  if (references?.unverifiedByCaller.has(id)) {
    notices.push(
      references.canCaptureRelease.has(id) && references.unverifiedByEndpoint.has(id)
        ? 'Update this endpoint to track dependencies'
        : 'Dependencies unverified',
    );
  }
  if (unavailableCount > 0 && (ownChanges || changedCount > 0)) {
    notices.push(`${unavailableCount} referenced project${unavailableCount === 1 ? ' is' : 's are'} unavailable`);
  }

  let tone = ownStatus;
  let text = getWorkflowProjectStatusLabel(ownStatus);
  let referenceText: string | null = null;
  if (contributionOnly) {
    tone = contribution.status === 'published' ? 'published' : 'unpublished_changes';
    text = contribution.label;
  } else if (ownStatus !== 'unpublished' && (ownChanges || changedCount > 0 || unavailableCount > 0)) {
    tone = 'unpublished_changes';
    if (changedCount > 0) {
      text = ownChanges ? 'Unpublished changes here and' : 'Unpublished changes';
      referenceText = `${changedCount} referenced project${changedCount === 1 ? '' : 's'}`;
    } else if (!ownChanges) {
      text = `Referenced project${unavailableCount === 1 ? '' : 's'} unavailable`;
    }
  }
  return {
    tone,
    text,
    referenceText,
    contributionOnly,
    secondaryContribution: contributionOnly ? null : contribution,
    notice: notices.join('. ') || null,
  };
}

/** Endpoint settings retain their own dependency scope even when an app is published. */
export function getWorkflowProjectEndpointSummaryStatus(
  project: WorkflowProjectItem,
  references?: ReturnType<typeof buildWorkflowPublicationReferences> | null,
): WorkflowProjectSummaryStatus {
  return getWorkflowProjectSummaryStatus(
    project,
    references
      ? {
          ...references,
          changedByCaller: references.changedByEndpoint,
          unverifiedByCaller: references.unverifiedByEndpoint,
        }
      : references,
    project.settings.status,
  );
}
