import { useMemo, useState } from 'react';
import { toast } from 'react-toastify';
import { namespaceIdentity, MutationOutcomeUnknownError } from './workflowNamespaceMutations';
import { useWorkflowLibraryActionLifetime } from './useWorkflowLibraryActionLifetime';
import { useProjectPublicationReview } from './useProjectPublicationReview';
import {
  deleteWorkflowProject,
  publishWorkflowProject,
  reviewEndpointRelease,
  publishWorkflowProjectWebApps,
  unpublishWorkflowProject,
  updateWorkflowEndpointAccess,
  unpublishWorkflowProjectWebApp,
  updateWorkflowProjectWebAppAccess,
} from './workflowApi';
import { WORKFLOW_ENDPOINT_MAIN_GRAPH_REQUIRED_MESSAGE } from '../../studio-server-shared/workflow-types';
import { ENDPOINT_NAME_PATTERN, validateEndpointName, webAppAccessForm } from './projectSettingsForm';
import { isUnconfirmedPublication } from './publicationVersion';
import type {
  WorkflowPublicationPreconditions,
  WorkflowProjectItem,
  WorkflowProjectWebAppSummary,
  WorkflowTreeResponse,
} from './types';

type UseProjectSettingsActionsOptions = {
  activeProject: WorkflowProjectItem;
  allProjects: WorkflowProjectItem[];
  getDirtyProjectIds(): readonly string[];
  isOpen: boolean;
  onClose: () => void;
  onDeleteProject: (path: string, projectId?: string | null) => void;
  // Tree refresh returns null on failure or when superseded by another refresh.
  onRefresh: () => Promise<WorkflowTreeResponse | null>;
  onStructuralMutation?: (message: string) => void;
};

type WebAppWithAccess = WorkflowProjectWebAppSummary & { access: ReturnType<typeof webAppAccessForm> };

export function useProjectSettingsActions(options: UseProjectSettingsActionsOptions) {
  const { activeProject, allProjects, getDirtyProjectIds, isOpen, onClose, onDeleteProject, onRefresh } = options;
  const captureDelete = useWorkflowLibraryActionLifetime(
    isOpen ? activeProject.projectMetadataId ?? activeProject.absolutePath : null,
  );
  const [savingSettings, setSavingSettings] = useState(false);
  const [savingEndpointAccess, setSavingEndpointAccess] = useState(false);
  const [savingWebApps, setSavingWebApps] = useState(false);
  const [deletingProject, setDeletingProject] = useState(false);

  const {
    settingsDraft,
    reviewedPublication,
    snapshotProject,
    publicationConflict,
    webApps,
    webAppSlugDrafts,
    accessDrafts,
    hasMainGraph,
    loadingWebApps,
    handleSettingsDraftChange,
    handleWebAppSlugDraftChange,
    handleWebAppAllowedEmailsDraftChange,
    handleWebAppPublicAccessChange,
    reloadWebApps,
    acceptReturnedPublication,
    refreshUnconfirmedPublication,
    reviewLatestPublication,
    markPublicationChanged,
  } = useProjectPublicationReview({ activeProject, isOpen, onRefresh });

  const trimmedDraftEndpointName = useMemo(() => settingsDraft.endpointName.trim(), [settingsDraft.endpointName]);
  const endpointLookupName = useMemo(() => trimmedDraftEndpointName.toLowerCase(), [trimmedDraftEndpointName]);

  const endpointDuplicateProject = useMemo(() => {
    if (!endpointLookupName) {
      return null;
    }

    return (
      allProjects.find(
        (project) =>
          project.absolutePath !== activeProject.absolutePath &&
          project.settings.status !== 'unpublished' &&
          project.settings.endpointName.trim().toLowerCase() === endpointLookupName,
      ) ?? null
    );
  }, [activeProject.absolutePath, allProjects, endpointLookupName]);

  const endpointValidationError = useMemo(() => {
    if (hasMainGraph === false) {
      return WORKFLOW_ENDPOINT_MAIN_GRAPH_REQUIRED_MESSAGE;
    }

    const endpointNameError = validateEndpointName(
      trimmedDraftEndpointName,
      endpointDuplicateProject?.fileName ?? null,
    );
    return endpointNameError;
  }, [endpointDuplicateProject, hasMainGraph, trimmedDraftEndpointName]);

  const webAppSlugValidationErrors = useMemo(() => {
    const errors: Record<string, string> = {};
    const seenSlugs = new Map<string, string>();

    for (const webApp of webApps) {
      if (webApp.isMissingFromProject && webApp.publishedSlug) {
        seenSlugs.set(webApp.publishedSlug.toLowerCase(), webApp.name);
      }
    }

    for (const webApp of webApps) {
      const slug = (webAppSlugDrafts[webApp.uiGraphId] ?? '').trim();
      if (webApp.isMissingFromProject) {
        continue;
      }

      if (!slug) {
        errors[webApp.uiGraphId] = 'Web app URL slug is required.';
        continue;
      }

      if (!ENDPOINT_NAME_PATTERN.test(slug)) {
        errors[webApp.uiGraphId] = 'URL slug must contain only letters, numbers, and hyphens.';
        continue;
      }

      const lookup = slug.toLowerCase();
      const existingWebAppName = seenSlugs.get(lookup);
      if (existingWebAppName) {
        errors[webApp.uiGraphId] = `URL slug is already used by ${existingWebAppName}.`;
        continue;
      }

      seenSlugs.set(lookup, webApp.name);
    }

    return errors;
  }, [webApps, webAppSlugDrafts]);

  const webAppsWithAccess = useMemo(() => webApps.map((app) => ({
    ...app,
    access: webAppAccessForm(
      app,
      accessDrafts.emails[app.uiGraphId] ?? '',
      accessDrafts.publicAccess[app.uiGraphId] ?? false,
    ),
  })), [accessDrafts, webApps]);

  const requireReviewedPublication = (): WorkflowPublicationPreconditions | null => {
    if (reviewedPublication) return reviewedPublication;
    toast.error('Review the latest project and publication state before trying again.');
    return null;
  };

  const handlePublicationError = async (
    error: { status?: number; code?: string; message?: string },
    fallback: string,
    submitted = true,
  ) => {
    if (submitted && isUnconfirmedPublication(error)) {
      await refreshUnconfirmedPublication();
      return;
    }
    if (error.status === 409 && error.code?.startsWith('publication_')) {
      markPublicationChanged();
    }
    toast.error(error.message || fallback);
  };

  const refreshTreeAfterSuccess = async () => {
    try {
      if (!(await onRefresh()))
        toast.error('The change succeeded, but the project list could not refresh. Refresh to see the latest state.');
    } catch {
      toast.error('The change succeeded, but the project list could not refresh. Refresh to see the latest state.');
    }
  };

  const handlePublishProject = async () => {
    if (endpointValidationError) {
      return;
    }
    const preconditions = requireReviewedPublication();
    if (!preconditions?.expectedDraftRevisionId) return;

    setSavingSettings(true);
    let submitting = false;

    try {
      const release = await reviewEndpointRelease(activeProject.relativePath, preconditions);
      const dirtyIds = new Set(getDirtyProjectIds());
      if (
        dirtyIds.has(preconditions.expectedProjectId) ||
        release?.projects.some((project) => project.fromDraft && dirtyIds.has(project.projectId))
      ) {
        toast.error('Save the edited projects before publishing this endpoint.');
        return;
      }
      if (
        release?.missingRollback &&
        !window.confirm(
          'The currently served revision cannot be captured for rollback. Publish the reviewed replacement?',
        )
      )
        return;
      submitting = true;
      const project = await publishWorkflowProject(
        activeProject.relativePath,
        {
          endpointName: settingsDraft.endpointName,
          releaseReviewToken: release?.token,
          acknowledgeMissingRollback: release?.missingRollback,
        },
        preconditions,
      );
      submitting = false;
      acceptReturnedPublication(project, preconditions);
      await refreshTreeAfterSuccess();
    } catch (err: any) {
      await handlePublicationError(err, 'Failed to update project publication state', submitting);
    } finally {
      setSavingSettings(false);
    }
  };

  const handleUnpublishProject = async () => {
    const preconditions = requireReviewedPublication();
    if (!preconditions) return;
    const shouldProceed = window.confirm(`Unpublish project "${activeProject.fileName}"?`);
    if (!shouldProceed) {
      return;
    }

    setSavingSettings(true);

    try {
      const project = await unpublishWorkflowProject(activeProject.relativePath, preconditions);
      acceptReturnedPublication(project, preconditions);
      await refreshTreeAfterSuccess();
    } catch (err: any) {
      await handlePublicationError(err, 'Failed to update project publication state');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleEndpointAccessChange = async (access: 'public' | 'internal') => {
    const currentProject = snapshotProject ?? activeProject;
    if (
      currentProject.settings.status === 'unpublished' ||
      access === (currentProject.settings.endpointAccess ?? 'public')
    )
      return;
    const preconditions = requireReviewedPublication();
    if (!preconditions) return;
    setSavingEndpointAccess(true);
    try {
      const project = await updateWorkflowEndpointAccess(activeProject.relativePath, access, preconditions);
      acceptReturnedPublication(project, preconditions);
      await refreshTreeAfterSuccess();
    } catch (err: any) {
      await handlePublicationError(err, 'Failed to update endpoint access');
    } finally {
      setSavingEndpointAccess(false);
    }
  };

  const handleDeleteActiveProject = async () => {
    const isCurrent = captureDelete();
    const shouldDelete = window.confirm(`Delete project "${activeProject.name}"? This cannot be undone.`);
    if (!shouldDelete) {
      return;
    }

    setDeletingProject(true);

    try {
      const deletedProject = await deleteWorkflowProject(activeProject.relativePath, namespaceIdentity(activeProject));
      onDeleteProject(activeProject.absolutePath, deletedProject.projectId);
      if (isCurrent()) onClose();
      if (options.onStructuralMutation)
        options.onStructuralMutation('Project deleted, but library synchronization is pending.');
      else await onRefresh();
    } catch (err: any) {
      if (err instanceof MutationOutcomeUnknownError) options.onStructuralMutation?.(err.message);
      if (isCurrent()) toast.error(err.message || 'Failed to delete project');
    } finally {
      setDeletingProject(false);
    }
  };

  const handlePublishWebApp = async ({ uiGraphId, access, isMissingFromProject }: WebAppWithAccess) => {
    const preconditions = requireReviewedPublication();
    if (!preconditions?.expectedDraftRevisionId || isMissingFromProject) return;
    const validationError = webAppSlugValidationErrors[uiGraphId] ?? access.error;
    if (validationError) {
      toast.error(validationError);
      return;
    }

    const slug = (webAppSlugDrafts[uiGraphId] ?? '').trim();
    setSavingWebApps(true);

    try {
      const project = await publishWorkflowProjectWebApps(activeProject.relativePath, [{ ...access.update, slug }], preconditions);
      await reloadWebApps(project, preconditions);
      await refreshTreeAfterSuccess();
    } catch (err: any) {
      await handlePublicationError(err, 'Failed to publish web app');
    } finally {
      setSavingWebApps(false);
    }
  };

  const handleSaveWebAppAccess = async ({ access }: WebAppWithAccess) => {
    const preconditions = requireReviewedPublication();
    if (!preconditions) return;
    if (access.error) {
      toast.error(access.error);
      return;
    }

    setSavingWebApps(true);

    try {
      const project = await updateWorkflowProjectWebAppAccess(
        activeProject.relativePath,
        [access.update],
        preconditions,
      );
      await reloadWebApps(project, preconditions);
      await refreshTreeAfterSuccess();
    } catch (err: any) {
      await handlePublicationError(err, 'Failed to update web app access');
    } finally {
      setSavingWebApps(false);
    }
  };

  const handleUnpublishWebApp = async (webApp: WorkflowProjectWebAppSummary) => {
    const preconditions = requireReviewedPublication();
    if (!preconditions) return;
    const shouldProceed = window.confirm(`Unpublish web app "${webApp.name}"?`);
    if (!shouldProceed) {
      return;
    }

    setSavingWebApps(true);

    try {
      const project = await unpublishWorkflowProjectWebApp(activeProject.relativePath, webApp.uiGraphId, preconditions);
      await reloadWebApps(project, preconditions);
      await refreshTreeAfterSuccess();
    } catch (err: any) {
      await handlePublicationError(err, 'Failed to unpublish web app');
    } finally {
      setSavingWebApps(false);
    }
  };

  return {
    settingsDraft,
    snapshotProject,
    savingSettings,
    savingEndpointAccess,
    webApps: webAppsWithAccess,
    webAppSlugDrafts,
    webAppSlugValidationErrors,
    loadingWebApps,
    reviewedPublication,
    publicationConflict,
    refreshUnconfirmedPublication,
    reviewLatestPublication,
    savingWebApps,
    deletingProject,
    trimmedDraftEndpointName,
    endpointValidationError,
    handleSettingsDraftChange,
    handleWebAppSlugDraftChange,
    handleWebAppAllowedEmailsDraftChange,
    handleWebAppPublicAccessChange,
    handlePublishProject,
    handleUnpublishProject,
    handleEndpointAccessChange,
    handlePublishWebApp,
    handleUnpublishWebApp,
    handleSaveWebAppAccess,
    handleDeleteActiveProject,
  };
}
