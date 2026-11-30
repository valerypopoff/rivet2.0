import type { FC } from 'react';
import type { HostedRouteConfig } from './types';
import { WorkflowFolderContextMenu } from './WorkflowFolderContextMenu';
import { WorkflowProjectContextMenu } from './WorkflowProjectContextMenu';
import type { useWorkflowLibraryController } from './useWorkflowLibraryController';

type WorkflowLibraryController = ReturnType<typeof useWorkflowLibraryController>;

export const WorkflowLibraryContextMenus: FC<{
  controller: WorkflowLibraryController;
  routeConfig: HostedRouteConfig;
  onCompareBundle?: (bundleId: string, opener?: HTMLElement) => void;
  onShowBundleConnections?: (bundleId: string, opener?: HTMLElement) => void;
  openedProjectPath: string;
  hasUnsavedChanges: boolean;
  onSave: () => void;
}> = ({
  controller,
  routeConfig,
  onCompareBundle,
  onShowBundleConnections,
  openedProjectPath,
  hasUnsavedChanges,
  onSave,
}) => {
  const {
    folderContextMenuState,
    projectContextMenuState,
    closeFolderContextMenu,
    closeProjectContextMenu,
    handleRenameFolderFromContextMenu,
    handleCreateFolderFromContextMenu,
    handleCreateProjectFromContextMenu,
    handleUploadProjectFromFolder,
    handleDeleteFolderFromContextMenu,
    handleRenameProjectFromContextMenu,
    handleInspectProjectRecordingsFromContextMenu,
    handleInspectProjectStatisticsFromContextMenu,
    handleDownloadProject,
    handleDuplicateProject,
    handleCompareProjectFromContextMenu,
    canCompareWithProject,
    handleCompareOpenedProjectToPublishedVersionFromContextMenu,
    canCompareOpenedProjectToPublishedVersion,
    handleDeleteProjectFromContextMenu,
    isFolderEmpty,
  } = controller;
  const project = projectContextMenuState
    ? controller.allProjects.find((item) => item.absolutePath === projectContextMenuState.project.absolutePath) ??
      projectContextMenuState.project
    : null;

  return (
    <>
      {folderContextMenuState ? (
        <WorkflowFolderContextMenu
          key={`${folderContextMenuState.folder.relativePath}:${folderContextMenuState.x}:${folderContextMenuState.y}`}
          isOpen
          folder={folderContextMenuState.folder}
          x={folderContextMenuState.x}
          y={folderContextMenuState.y}
          onClose={closeFolderContextMenu}
          canDelete={
            folderContextMenuState.folder.bundleId
              ? !controller.bundleAction
              : isFolderEmpty(folderContextMenuState.folder)
          }
          bundleActions={
            controller.explicitBundles
              ? {
                  canConvert:
                    Boolean(folderContextMenuState.folder.bundleId) ||
                    !controller.bundleFolders.some(
                      (folder) =>
                        folder.bundleId &&
                        (folderContextMenuState.folder.relativePath.startsWith(`${folder.relativePath}/`) ||
                          folder.relativePath.startsWith(`${folderContextMenuState.folder.relativePath}/`)),
                    ),
                  convert: () => void controller.handleToggleBundleKind(),
                  duplicate: () => void controller.handleDuplicateBundle(),
                  merge: controller.canMergeBundles ? controller.handleMergeBundle : undefined,
                  compare:
                    controller.bundleCompare && onCompareBundle
                      ? () => {
                          const id = folderContextMenuState.folder.bundleId;
                          closeFolderContextMenu();
                          if (id) onCompareBundle(id, folderContextMenuState.opener);
                        }
                      : undefined,
                  busy: controller.bundleAction !== null,
                  download: controller.handleDownloadBundle,
                  connections: onShowBundleConnections
                    ? () => {
                        const id = folderContextMenuState.folder.bundleId;
                        closeFolderContextMenu();
                        if (id) onShowBundleConnections(id, folderContextMenuState.opener);
                      }
                    : undefined,
                }
              : undefined
          }
          onRename={() => void handleRenameFolderFromContextMenu()}
          onCreateFolder={() => void handleCreateFolderFromContextMenu()}
          onCreateProject={() => void handleCreateProjectFromContextMenu()}
          onUploadProject={() => void handleUploadProjectFromFolder()}
          onUploadBundle={
            controller.canUploadBundleToFolder(folderContextMenuState.folder)
              ? controller.handleUploadBundleFromFolder
              : undefined
          }
          onDelete={() => void handleDeleteFolderFromContextMenu()}
        />
      ) : null}
      {projectContextMenuState && project ? (
        <WorkflowProjectContextMenu
          key={`${projectContextMenuState.project.relativePath}:${projectContextMenuState.x}:${projectContextMenuState.y}`}
          isOpen
          project={project}
          routeConfig={routeConfig}
          x={projectContextMenuState.x}
          y={projectContextMenuState.y}
          onClose={closeProjectContextMenu}
          isCurrentlyOpen={project.absolutePath === openedProjectPath}
          hasUnsavedChanges={hasUnsavedChanges}
          editorReady={controller.editorReady}
          onSave={onSave}
          onOpenSettings={() => {
            closeProjectContextMenu();
            controller.openProjectSettingsModal(project);
          }}
          onRename={() => void handleRenameProjectFromContextMenu()}
          onInspectRecordings={handleInspectProjectRecordingsFromContextMenu}
          onInspectStatistics={handleInspectProjectStatisticsFromContextMenu}
          onDownload={() => void handleDownloadProject()}
          onDuplicate={() => void handleDuplicateProject()}
          canCompare={canCompareWithProject(projectContextMenuState.project)}
          onCompare={() => void handleCompareProjectFromContextMenu()}
          canCompareToPublishedVersion={canCompareOpenedProjectToPublishedVersion(projectContextMenuState.project)}
          onCompareToPublishedVersion={() => void handleCompareOpenedProjectToPublishedVersionFromContextMenu()}
          onDelete={() => void handleDeleteProjectFromContextMenu()}
        />
      ) : null}
    </>
  );
};
