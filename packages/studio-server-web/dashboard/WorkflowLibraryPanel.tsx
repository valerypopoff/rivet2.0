import Button from '@atlaskit/button';
import { ModalTransition } from '@atlaskit/modal-dialog';
import RecordingIcon from 'majesticons/line/video-line.svg?react';
import SettingsCogIcon from 'majesticons/line/settings-cog-line.svg?react';
import ScheduleIcon from 'majesticons/line/calendar-line.svg?react';
import type { Dispatch, FC, MouseEvent, SetStateAction } from 'react';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ScheduledRunsModal } from './ScheduledRunsModal';
import { requestScheduledRuns } from './scheduledRunApi';
import type { ScheduledRunSummary } from '../../studio-server-shared/scheduled-run-types';
import { WorkflowFolderTree } from './WorkflowFolderTree';
import { WorkflowBundleDragPreview } from './WorkflowBundleDragPreview';
import { WorkflowLibraryContextMenus } from './WorkflowLibraryContextMenus';
import { WorkflowLibraryModals } from './WorkflowLibraryModals';
import type {
  HostedRouteConfig,
  RecordingOpenResult,
  WorkflowProjectOpenOptions,
  WorkflowProjectPathMove,
} from './types';
import { getParentRelativePath } from './workflowLibraryHelpers';
import { getWorkflowProjectDotStatus } from './workflowProjectPublicationStatus';
import { useWorkflowLibraryController } from './useWorkflowLibraryController';
import type {
  ProjectCompareSideLabels,
  WorkflowProjectBindingReconciliationResult,
  HostedProjectReconciliationContext,
} from '../../studio-server-shared/editor-bridge';
import type { WorkflowProjectEditorBinding } from '../../studio-server-shared/workflow-types';
import './WorkflowLibraryPanel.css';
import type {
  BundleComparisonEditorState,
  BundleComparisonSend,
} from '../../studio-server-shared/workflow-bundle-comparison-types';
import { useWorkflowBundleComparison } from './useWorkflowBundleComparison';
import { WorkflowBundleComparisonTree } from './WorkflowBundleComparisonTree';
import { WorkflowHistoryPreviewPanel } from './WorkflowHistoryPreviewPanel';
import { WorkflowBundleConnectionsModal } from './WorkflowBundleConnectionsModal';
import type { HistoryPreviewSession } from './useWorkflowHistoryPreview';
import {
  useWorkflowReferenceOverview,
  WorkflowPublicationReferenceContext,
  WorkflowReferenceDetailsModal,
} from './WorkflowPublicationReferences';
const WorkflowEventsModal = lazy(() => import('./WorkflowEventsModal'));

interface WorkflowLibraryPanelProps {
  sendBundleComparison: BundleComparisonSend;
  bundleComparisonState: BundleComparisonEditorState;
  historyPreview: HistoryPreviewSession | null;
  getDirtyProjectIds(): readonly string[];
  onOpenHistoryProject(artifactId: string): void;
  onExitHistoryPreview(): void;
  editorInstanceId?: string | null;
  onBundleComparisonNavigator?: (handler: ((projectId: string, graphId: string) => boolean) | null) => void;
  onOpenProject: (path: string, options?: WorkflowProjectOpenOptions) => void;
  onRefreshOpenProjectFromDisk: (path: string) => void;
  onOpenRecording: (recordingId: string, options?: { replaceCurrent?: boolean }) => Promise<RecordingOpenResult>;
  onOpenPublishedVersionPreview: (
    relativePath: string,
    versionId: string,
    options?: { replaceCurrent?: boolean },
  ) => void;
  onCompareOpenProjectWith: (path: string, referencePath?: string, labels?: ProjectCompareSideLabels) => void;
  onSaveProject: () => void;
  onDeleteProject: (path: string, projectId?: string | null) => void;
  onWorkflowPathsMoved: (moves: WorkflowProjectPathMove[]) => Promise<void> | void;
  onReconcileWorkflowProjectBindings: (
    bindings: WorkflowProjectEditorBinding[],
    context: HostedProjectReconciliationContext,
  ) => Promise<WorkflowProjectBindingReconciliationResult>;
  onCaptureProjectReconciliation: () => Promise<HostedProjectReconciliationContext | null>;
  reconciliationSequence: number;
  onWorkflowProjectOpenIntent: (path: string) => void;
  onWorkflowProjectOpenIntentCanceled: (path: string) => void;
  onActiveWorkflowProjectPathChange: (path: string) => void;
  openedProjectPath: string;
  activeProjectHasUnsavedChanges: boolean;
  projectUnsavedChangesByPath?: Record<string, boolean>;
  editorReady: boolean;
  projectSaveSequence: number;
  collapsed: boolean;
  contentVisible: boolean;
  onToggleCollapse: () => void;
  routeConfig: HostedRouteConfig;
  onRouteConfigChange?: Dispatch<SetStateAction<HostedRouteConfig>>;
}

const SidebarOpenIcon: FC = () => (
  <svg aria-hidden="true" fill="none" viewBox="0 0 16 16">
    <rect x="2.75" y="3.5" width="10.5" height="9" rx="1.25" stroke="currentColor" strokeWidth="1.25" />
    <path d="M5.25 4.75v6.5" stroke="currentColor" strokeLinecap="round" strokeWidth="1.25" />
  </svg>
);

const SidebarExpandIcon: FC = () => (
  <svg aria-hidden="true" fill="none" viewBox="0 0 16 16">
    <path
      d="M6 4.5 9.5 8 6 11.5"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.5"
    />
  </svg>
);

export const WorkflowLibraryPanel: FC<WorkflowLibraryPanelProps> = ({
  sendBundleComparison,
  bundleComparisonState,
  historyPreview,
  getDirtyProjectIds,
  onOpenHistoryProject,
  onExitHistoryPreview,
  editorInstanceId,
  onBundleComparisonNavigator,
  onOpenProject,
  onRefreshOpenProjectFromDisk,
  onOpenRecording,
  onOpenPublishedVersionPreview,
  onCompareOpenProjectWith,
  onSaveProject,
  onDeleteProject,
  onWorkflowPathsMoved,
  onReconcileWorkflowProjectBindings,
  onCaptureProjectReconciliation,
  reconciliationSequence,
  onWorkflowProjectOpenIntent,
  onWorkflowProjectOpenIntentCanceled,
  onActiveWorkflowProjectPathChange,
  openedProjectPath,
  activeProjectHasUnsavedChanges,
  projectUnsavedChangesByPath = {},
  editorReady,
  projectSaveSequence,
  collapsed,
  contentVisible,
  onToggleCollapse,
  routeConfig,
  onRouteConfigChange,
}) => {
  const comparison = useWorkflowBundleComparison(
    sendBundleComparison,
    bundleComparisonState,
    editorInstanceId,
    projectSaveSequence,
  );
  const bodyRef = useRef<HTMLDivElement>(null);
  const libraryScroll = useRef(0);
  const comparing = useRef(false);
  useLayoutEffect(() => {
    const active = !!historyPreview || comparison.session !== null || comparison.pending !== null;
    if (active && !comparing.current) libraryScroll.current = bodyRef.current?.scrollTop ?? 0;
    if (!active && comparing.current && bodyRef.current) bodyRef.current.scrollTop = libraryScroll.current;
    comparing.current = active;
  }, [comparison.session, comparison.pending, historyPreview]);
  useEffect(() => {
    onBundleComparisonNavigator?.(comparison.navigate);
    return () => onBundleComparisonNavigator?.(null);
  }, [comparison.navigate, onBundleComparisonNavigator]);
  const [scheduledRunsOpen, setScheduledRunsOpen] = useState(false);
  const [actionsExpanded, setActionsExpanded] = useState(false);
  const moreActionsButton = useRef<HTMLButtonElement>(null);
  const collapseActionsButton = useRef<HTMLButtonElement>(null);
  const expandActions = (event: MouseEvent<HTMLButtonElement>) => {
    setActionsExpanded(true);
    if (event.detail === 0) requestAnimationFrame(() => collapseActionsButton.current?.focus());
  };
  const collapseActions = (event: MouseEvent<HTMLButtonElement>) => {
    setActionsExpanded(false);
    if (event.detail === 0) requestAnimationFrame(() => moreActionsButton.current?.focus());
  };
  const [eventsOpen, setEventsOpen] = useState(false);
  const [eventsLoaded, setEventsLoaded] = useState(false);
  const eventsOpener = useRef<HTMLElement | null>(null);
  const closeWorkflowEvents = () => {
    setEventsOpen(false);
    requestAnimationFrame(() => {
      if (eventsOpener.current?.isConnected) eventsOpener.current.focus({ preventScroll: true });
    });
  };
  const [connectionsBundle, setConnectionsBundle] = useState<{ id: string; opener?: HTMLElement } | null>(null);
  const [enabledScheduleCount, setEnabledScheduleCount] = useState<number | null>(null);
  useEffect(() => {
    if (scheduledRunsOpen) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let inFlight = false;
    const poll = async () => {
      if (inFlight || controller.signal.aborted) return;
      inFlight = true;
      try {
        if (!document.hidden) {
          const result = await requestScheduledRuns<ScheduledRunSummary>(
            '/summary',
            'GET',
            undefined,
            controller.signal,
          );
          if (!controller.signal.aborted)
            setEnabledScheduleCount(
              Number.isSafeInteger(result.enabledCount) && result.enabledCount >= 0 ? result.enabledCount : null,
            );
        }
      } catch {
        if (!controller.signal.aborted) setEnabledScheduleCount(null);
      } finally {
        inFlight = false;
        if (!controller.signal.aborted) timer = setTimeout(() => void poll(), 30_000);
      }
    };
    const onVisibilityChange = () => {
      clearTimeout(timer);
      void poll();
    };
    void poll();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [scheduledRunsOpen]);
  const controller = useWorkflowLibraryController({
    bundleComparisonActive: comparison.session !== null,
    bundleComparisonModalOpen: comparison.modal !== null,
    onOpenProject,
    onRefreshOpenProjectFromDisk,
    onOpenRecording,
    onOpenPublishedVersionPreview: (path, versionId, options) => {
      if (!options?.replaceCurrent && (comparison.session || comparison.pending)) comparison.exit();
      onOpenPublishedVersionPreview(path, versionId, options);
    },
    onCompareOpenProjectWith,
    onDeleteProject,
    onWorkflowPathsMoved,
    onReconcileWorkflowProjectBindings,
    onCaptureProjectReconciliation,
    reconciliationSequence,
    onWorkflowProjectOpenIntent,
    onWorkflowProjectOpenIntentCanceled,
    onActiveWorkflowProjectPathChange,
    openedProjectPath,
    editorReady,
    projectSaveSequence,
  });

  const {
    folders,
    rootProjects,
    folderIds,
    activePath,
    openedWorkflowProject,
    loading,
    error,
    expandedFolders,
    draggedItem,
    dropTargetFolderPath,
    editingFolderId,
    renamingFolderId,
    editingProjectPath,
    renamingProjectPath,
    dragOverRoot,
    handleCreateFolder,
    handleProjectContextMenu,
    handleFolderContextMenu,
    handleDragStart,
    handleDragEnd,
    handleFolderRowClick,
    handleFolderRowKeyDown,
    handleProjectRowKeyDown,
    handleSubmitFolderRename,
    handleCancelFolderRename,
    handleSubmitProjectRename,
    handleCancelProjectRename,
    handleFolderDragOver,
    handleFolderDrop,
    handleFolderDragLeave,
    handleRootDragOver,
    handleRootDragLeave,
    handleRootDrop,
    onProjectPreviewOpen,
    onProjectPersistentOpen,
    setProjectRowRef,
    openRunRecordingsModal,
    openRunStatisticsModal,
    setPublishedItemsOpen,
    runRecordingsRetained,
    runRecordingsFoundCount,
    setAppSettingsOpen,
  } = controller;

  const treeGeneration = useMemo(() => ({ folders, rootProjects }), [folders, rootProjects]);
  const references = useWorkflowReferenceOverview(controller.allProjects, treeGeneration);
  let bodyContent: JSX.Element | null = null;
  const membershipChanged =
    comparison.session &&
    !loading &&
    !error &&
    [comparison.session.manifest.older, comparison.session.manifest.newer].some((catalog) => {
      const root = controller.bundleFolders.find((folder) => folder.bundleId === catalog.bundleId);
      const members = controller.allProjects.filter((project) => project.bundleId === catalog.bundleId);
      return (
        !root ||
        root.relativePath !== catalog.relativePath ||
        members.length !== catalog.projects.length ||
        catalog.projects.some(
          (member) =>
            !members.some(
              (project) =>
                project.id === member.projectId &&
                project.relativePath === `${catalog.relativePath}/${member.relativePath}`,
            ),
        )
      );
    });
  if (comparison.session) {
    bodyContent = (
      <WorkflowBundleComparisonTree
        older={comparison.session.manifest.older}
        newer={comparison.session.manifest.newer}
        pairs={comparison.session.pairs}
        selected={comparison.selected}
        pending={comparison.pending}
        errors={comparison.errors}
        changedProjects={comparison.changedProjects}
        changeError={comparison.changeError}
        dirtyProjects={
          new Set(
            controller.allProjects
              .filter((p) => projectUnsavedChangesByPath[p.absolutePath])
              .map((p) => p.projectMetadataId ?? p.id),
          )
        }
        onSelect={comparison.select}
        onProjectContextMenu={(projectId, event) => {
          const project = controller.allProjects.find(
            (item) =>
              item.bundleId === comparison.session?.manifest.newer.bundleId &&
              (item.id === projectId || item.projectMetadataId === projectId),
          );
          if (project) handleProjectContextMenu(project, event);
        }}
      />
    );
  } else if (loading) {
    bodyContent = <div className="state">Loading folders...</div>;
  } else if (error) {
    bodyContent = <div className="state">{error}</div>;
  } else if (folderIds.length === 0 && rootProjects.length === 0) {
    bodyContent = <div className="state">No workflow projects yet. Use + New folder to create the first folder.</div>;
  } else {
    bodyContent = (
      <WorkflowFolderTree
        folders={folders}
        rootProjects={rootProjects}
        activePath={activePath}
        draggedItem={draggedItem}
        dropTargetFolderPath={dropTargetFolderPath}
        editingFolderId={editingFolderId}
        renamingFolderId={renamingFolderId}
        editingProjectPath={editingProjectPath}
        renamingProjectPath={renamingProjectPath}
        expandedFolders={expandedFolders}
        editorReady={editorReady}
        setProjectRowRef={setProjectRowRef}
        onProjectPreviewOpen={onProjectPreviewOpen}
        onProjectPersistentOpen={onProjectPersistentOpen}
        onProjectContextMenu={handleProjectContextMenu}
        onFolderContextMenu={handleFolderContextMenu}
        onShowBundleConnections={(id, opener) => setConnectionsBundle({ id, opener })}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onFolderClick={handleFolderRowClick}
        onFolderKeyDown={handleFolderRowKeyDown}
        onProjectKeyDown={handleProjectRowKeyDown}
        onFolderRenameSubmit={handleSubmitFolderRename}
        onFolderRenameCancel={handleCancelFolderRename}
        onProjectRenameSubmit={handleSubmitProjectRename}
        onProjectRenameCancel={handleCancelProjectRename}
        onFolderDragOver={handleFolderDragOver}
        onFolderDrop={(folder) => (event) => void handleFolderDrop(folder)(event)}
        onFolderDragLeave={handleFolderDragLeave}
        getParentRelativePath={getParentRelativePath}
      />
    );
  }

  const panelContentVisible = contentVisible && !collapsed;
  const openedProjectDotStatus = openedWorkflowProject
    ? getWorkflowProjectDotStatus(openedWorkflowProject, references.value)
    : null;

  return (
    <WorkflowPublicationReferenceContext.Provider value={references.value}>
      <div className="workflow-library-panel">
        <div
          className={`workflow-library-panel-content${panelContentVisible ? '' : ' workflow-library-panel-content-hidden'}`}
          aria-hidden={panelContentVisible ? undefined : true}
        >
          <button
            type="button"
            className="header"
            onClick={onToggleCollapse}
            title="Collapse folders pane"
            aria-label="Collapse folders pane"
            aria-expanded={collapsed ? 'false' : 'true'}
            tabIndex={panelContentVisible ? undefined : -1}
          >
            <span className="header-collapse-icon">
              <SidebarOpenIcon />
            </span>
            <span className="header-title">Rivet Studio Server</span>
          </button>

          <div
            ref={bodyRef}
            className={`body${dragOverRoot ? ' drag-over-root' : ''}`}
            onDragOver={comparison.session || historyPreview ? undefined : handleRootDragOver}
            onDragLeave={comparison.session || historyPreview ? undefined : handleRootDragLeave}
            onDrop={comparison.session || historyPreview ? undefined : (event) => void handleRootDrop(event)}
          >
            {comparison.session || comparison.pending ? (
              <div className="bundle-comparison-toolbar">
                <div className="bundle-comparison-title">
                  {comparison.session
                    ? `Older · ${comparison.session.manifest.older.name} (saved) → Newer · ${comparison.session.manifest.newer.name} (editable)`
                    : 'Opening bundle comparison…'}
                </div>
                <Button onClick={comparison.exit}>Exit comparison</Button>
              </div>
            ) : null}
            {comparison.error ? (
              <div className="workflow-project-bundle-error" role="alert">
                {comparison.error}
              </div>
            ) : null}
            {comparison.session && comparison.changeError ? (
              <div className="workflow-project-bundle-error bundle-comparison-check-error" role="alert">
                <span>{comparison.changeError}</span>
                <Button onClick={comparison.retryChanges}>Retry check</Button>
              </div>
            ) : null}
            {membershipChanged ? (
              <div className="workflow-project-bundle-warning" role="status">
                Bundle membership or locations changed. Exit comparison and start again to review the updated bundles.
              </div>
            ) : null}
            {historyPreview ? (
              <WorkflowHistoryPreviewPanel
                key={historyPreview.id}
                session={historyPreview}
                openedPath={openedProjectPath}
                bundleFolders={controller.bundleFolders}
                onOpen={onOpenHistoryProject}
                onExit={onExitHistoryPreview}
              />
            ) : (
              bodyContent
            )}
            {controller.bundleAction ? (
              <div className="bundle-action-status" role="status" title={controller.bundleAction.name}>
                {controller.bundleAction.kind === 'duplication'
                  ? `Duplicating ${controller.bundleAction.name} from saved versions…`
                  : `Converting ${controller.bundleAction.name}…`}
              </div>
            ) : null}
            {!comparison.session && !historyPreview ? (
              <div className="body-actions">
                <button
                  type="button"
                  className="link-button"
                  disabled={loading || !!error}
                  onClick={() => void handleCreateFolder()}
                >
                  + New folder
                </button>
              </div>
            ) : null}
          </div>

          <div className="panel-bottom-actions" role="group" aria-label="Server actions">
            <div className="panel-bottom-primary-actions">
              <div className={`panel-bottom-action-with-summary${runRecordingsRetained ? ' has-summary' : ''}`}>
                <Button
                  appearance="subtle"
                  className="panel-bottom-button project-settings-secondary-button button-size-m"
                  onClick={openRunRecordingsModal}
                  title="Browse workflow run recordings and load them into the editor"
                >
                  <span className="panel-bottom-button-icon" aria-hidden="true">
                    <RecordingIcon />
                  </span>
                  <span className="panel-bottom-button-label">Run recordings</span>
                </Button>
                {runRecordingsRetained ? (
                  <div className="panel-bottom-action-summary">
                    {runRecordingsFoundCount === null ? 'Found: —' : `Found: ${runRecordingsFoundCount}`}
                  </div>
                ) : null}
              </div>
              {actionsExpanded && (
                <button
                  type="button"
                  className="panel-bottom-collapse-button"
                  aria-label="Collapse actions"
                  aria-expanded={true}
                  aria-controls="server-extra-actions"
                  title="Collapse actions"
                  ref={collapseActionsButton}
                  onClick={collapseActions}
                >
                  ×
                </button>
              )}
            </div>
            <div className="panel-bottom-extra-actions" id="server-extra-actions" hidden={!actionsExpanded}>
              <Button
                appearance="subtle"
                className="panel-bottom-button project-settings-secondary-button button-size-m"
                onClick={() => openRunStatisticsModal()}
                title="Compare recorded workflow and web app execution time"
              >
                <span className="panel-bottom-button-label">Run statistics</span>
              </Button>
              <Button
                appearance="subtle"
                className="panel-bottom-button project-settings-secondary-button button-size-m"
                onClick={() => setPublishedItemsOpen(true)}
                title="Browse published workflow endpoints and web apps"
              >
                <span className="panel-bottom-button-label">Published</span>
              </Button>
              <Button
                appearance="subtle"
                className="panel-bottom-button project-settings-secondary-button button-size-m"
                onClick={(event) => {
                  eventsOpener.current = event.currentTarget;
                  setEventsLoaded(true);
                  setEventsOpen(true);
                }}
              >
                <span className="panel-bottom-button-label">Workflow events</span>
              </Button>
              <div className={`panel-bottom-action-with-summary${enabledScheduleCount ? ' has-summary' : ''}`}>
                <Button
                  appearance="subtle"
                  className="panel-bottom-button project-settings-secondary-button button-size-m"
                  onClick={() => setScheduledRunsOpen(true)}
                  title="Schedule saved projects to run automatically"
                >
                  <span className="panel-bottom-button-icon" aria-hidden="true">
                    <ScheduleIcon />
                  </span>
                  <span className="panel-bottom-button-label">Scheduled runs</span>
                </Button>
                {enabledScheduleCount ? (
                  <div
                    className="panel-bottom-action-summary"
                    aria-label={`${enabledScheduleCount} enabled scheduled runs`}
                  >
                    Enabled: {enabledScheduleCount}
                  </div>
                ) : null}
              </div>
              <Button
                appearance="subtle"
                className="panel-bottom-button project-settings-secondary-button button-size-m"
                onClick={() => setAppSettingsOpen(true)}
                title="Open app settings"
              >
                <span className="panel-bottom-button-icon" aria-hidden="true">
                  <SettingsCogIcon />
                </span>
                <span className="panel-bottom-button-label">Settings</span>
              </Button>
            </div>
            {!actionsExpanded && (
              <Button
                appearance="subtle"
                className="panel-bottom-button project-settings-secondary-button button-size-m"
                aria-label="Show all actions"
                aria-expanded={false}
                aria-controls="server-extra-actions"
                title="Show all actions"
                ref={moreActionsButton}
                onClick={expandActions}
              >
                <span className="panel-bottom-button-label">
                  <svg className="panel-bottom-more-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <circle cx="4" cy="12" r="2" />
                    <circle cx="12" cy="12" r="2" />
                    <circle cx="20" cy="12" r="2" />
                  </svg>
                </span>
              </Button>
            )}
          </div>

          <ModalTransition>
            {eventsLoaded && (
              <Suspense fallback={null}>
                <WorkflowEventsModal open={eventsOpen} onClose={closeWorkflowEvents} />
              </Suspense>
            )}
            {connectionsBundle && (
              <WorkflowBundleConnectionsModal
                key={connectionsBundle.id}
                bundleId={connectionsBundle.id}
                bundle={controller.bundleFolders.find((folder) => folder.bundleId === connectionsBundle.id)}
                projects={controller.allProjects}
                returnFocusTo={connectionsBundle.opener}
                onClose={() => setConnectionsBundle(null)}
                onOpen={(project) => {
                  setConnectionsBundle(null);
                  onProjectPersistentOpen(project);
                }}
              />
            )}
            {references.dialog && (
              <WorkflowReferenceDetailsModal
                key={
                  'callerId' in references.dialog
                    ? references.dialog.callerId
                    : `project:${references.dialog.projectId}`
                }
                dialog={references.dialog}
                bundleFolders={controller.bundleFolders}
                projects={controller.allProjects}
                onOpen={onProjectPersistentOpen}
                onClose={references.close}
              />
            )}
          </ModalTransition>
          <WorkflowLibraryContextMenus
            controller={controller}
            routeConfig={routeConfig}
            openedProjectPath={openedProjectPath}
            hasUnsavedChanges={activeProjectHasUnsavedChanges}
            onSave={onSaveProject}
            onShowBundleConnections={(id, opener) => setConnectionsBundle({ id, opener })}
            onCompareBundle={(bundleId, opener) => {
              onExitHistoryPreview();
              comparison.begin(bundleId, opener);
            }}
          />
          <WorkflowBundleDragPreview preview={controller.dragPreview} />
          <WorkflowLibraryModals
            comparison={comparison}
            controller={controller}
            getDirtyProjectIds={getDirtyProjectIds}
            routeConfig={routeConfig}
            onRouteConfigChange={onRouteConfigChange}
          />
          {scheduledRunsOpen ? (
            <ScheduledRunsModal
              projects={controller.allProjects}
              onClose={() => setScheduledRunsOpen(false)}
              onOpenRecording={onOpenRecording}
              onEnabledCountChange={setEnabledScheduleCount}
            />
          ) : null}
        </div>

        {collapsed ? (
          <button
            type="button"
            className="collapsed-strip-button"
            onClick={onToggleCollapse}
            title="Expand folders pane"
            aria-label="Expand folders pane"
            aria-expanded="false"
          >
            <SidebarExpandIcon />
            {openedProjectDotStatus ? (
              <span className={`collapsed-strip-status-dot ${openedProjectDotStatus}`} aria-hidden="true" />
            ) : null}
          </button>
        ) : null}
      </div>
    </WorkflowPublicationReferenceContext.Provider>
  );
};
