import type { UiGraphComponent } from '@valerypopoff/rivet2-core';
import { createContext, useContext, type FC, type ReactNode } from 'react';
import type { FileMenuConfig } from '../utils/fileMenuConfiguration.js';
import type { WorkspaceTabsConfig } from '../utils/workspaceTabs.js';
import type { DebuggerConnectionPolicy } from '../utils/debuggerConnectionSettings.js';

export type RivetAppHostCapability = 'aiAssist' | 'aiGraphBuilder' | 'recordings' | 'evaluationInputCopy';

export type RivetAppHostUiConfig = {
  /** Server-only node availability; event writes still require the server's saved recording setting. */
  workflowEvents?: boolean;
  WorkflowEventQueryBuilder?: FC<{ query: string; onApply: (query: string) => void; onClose: () => void }>;
  workflowEventDashboard?: {
    path: string;
    View: FC<{ path: string; component: Extract<UiGraphComponent, { type: 'eventTable' | 'eventChart' }> }>;
  };
  /**
   * Optional host-level opt-outs for editor features. Every capability remains
   * enabled unless a host explicitly sets it to false.
   */
  capabilities?: Partial<Record<RivetAppHostCapability, boolean>>;
  checkForUpdates?: boolean;
  debuggerConnection?: DebuggerConnectionPolicy;
  /** Cross-surface interaction only. The editor still owns menu state and positioning. */
  contextMenu?: {
    subscribeToExternalDismiss?: (owner: Document, dismiss: () => void) => () => void;
    releaseFocus?: (menu: HTMLElement | null) => void;
  };
  fileMenu?: FileMenuConfig;
  keyboardShortcuts?: {
    /**
     * Controls Rivet's save-project shortcut in hosted browser apps.
     *
     * - `undefined` preserves Rivet's existing platform behavior.
     * - `true` makes Rivet own Ctrl+S (Windows/Linux) or Cmd+S (macOS)
     *   without opting into any other browser-host shortcuts.
     * - `false` disables Rivet's save-project shortcut.
     */
    saveProject?: boolean;
  };
  nodeClipboard?: {
    /** Copy/duplicate the hovered node when no nodes are selected. Cut remains selection-only. */
    useHoveredNodeFallback?: boolean;
    /** Handle browser clipboard events and capture shortcuts before iframe-local handlers. */
    nativeEvents?: boolean;
  };
  preloadCodeEditor?: boolean;
  projectTabs?: {
    /** Show the backing file name beside the project title in active tabs. */
    showFileNames?: boolean;
  };
  projectSettings?: {
    /** Hide the project-reference editor without changing saved references or execution. */
    showProjectReferences?: boolean;
  };
  webApps?: {
    desktopPreview?: boolean;
  };
  workspaceTabs?: WorkspaceTabsConfig;
};

const DEFAULT_HOST_UI_CONFIG: RivetAppHostUiConfig = {};

const HostUiConfigContext = createContext<RivetAppHostUiConfig>(DEFAULT_HOST_UI_CONFIG);

export const HostUiConfigProvider: FC<{ config?: RivetAppHostUiConfig; children: ReactNode }> = ({
  config,
  children,
}) => {
  const value = config ?? DEFAULT_HOST_UI_CONFIG;
  return <HostUiConfigContext.Provider value={value}>{children}</HostUiConfigContext.Provider>;
};

export function useRivetAppHostUiConfig(): RivetAppHostUiConfig {
  return useContext(HostUiConfigContext);
}

export function shouldCheckForUpdates(config?: RivetAppHostUiConfig): boolean {
  return config?.checkForUpdates !== false;
}

export function shouldPreloadCodeEditor(config?: RivetAppHostUiConfig): boolean {
  return config?.preloadCodeEditor !== false;
}

export function isRivetAppHostCapabilityEnabled(
  config: RivetAppHostUiConfig | undefined,
  capability: RivetAppHostCapability,
): boolean {
  return config?.capabilities?.[capability] !== false;
}
