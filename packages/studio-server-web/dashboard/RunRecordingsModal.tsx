import ModalDialog, { ModalBody, ModalTransition } from '@atlaskit/modal-dialog';
import RefreshIcon from '@atlaskit/icon/glyph/refresh';
import { useCallback, useEffect, useMemo, useRef, useState, type FC } from 'react';

import { getWorkflowProjectStatusLabel } from './projectSettingsForm';
import { RecordingRunsTable } from './RecordingRunsTable';
import { RecordingWorkflowSelect, type RecordingWorkflowOption } from './RecordingWorkflowSelect';
import { SegmentedControl, SegmentedControlButton } from './SegmentedControl';
import type { RecordingOpenResult, WorkflowProjectItem, WorkflowRecordingWorkflowSummary } from './types';
import './RunRecordingsModal.css';
import { useRunRecordingsController } from './useRunRecordingsController';
import type { RecordingSubRunOrder } from './recording-run-hierarchy';

interface RunRecordingsModalProps {
  isOpen: boolean;
  isRetained: boolean;
  resetToken: number;
  initialProject?: WorkflowProjectItem | null;
  onDismiss: () => void;
  onClose: () => void;
  onOpenRecording: (recordingId: string) => Promise<RecordingOpenResult>;
  onFoundCountChange: (count: number | null) => void;
}

const runsPerPageOptions = [10, 20, 50, 100] as const;

const timestampFormatter = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function formatTimestamp(value: string | undefined): string {
  if (!value) {
    return 'Never';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return timestampFormatter.format(date);
}

function getWorkflowEndpoint(workflow: WorkflowRecordingWorkflowSummary): string {
  return workflow.project.settings.publishedEndpointName || workflow.project.settings.endpointName || '';
}

export const RunRecordingsModal: FC<RunRecordingsModalProps> = ({
  isOpen,
  isRetained,
  resetToken,
  initialProject = null,
  onDismiss,
  onClose,
  onOpenRecording,
  onFoundCountChange,
}) => {
  const [openingRecordingId, setOpeningRecordingId] = useState<string | null>(null);
  const [openingError, setOpeningError] = useState<string | null>(null);
  const openingAttemptRef = useRef(0);
  const {
    refresh,
    refreshToken,
    workflows,
    workflowsLoading,
    catalogError,
    retryCatalog,
    runsLoading,
    error,
    selectedWorkflowId,
    selectedWorkflow,
    runsPerPage,
    page,
    statusFilter,
    inputFilterVisible,
    inputFilterPath,
    inputFilterOperator,
    inputFilterValue,
    appliedInputFilter,
    inputFilterError,
    deletingRecordingId,
    overallRunsCount,
    allWorkflowsRunsCount,
    badRunsCount,
    filteredRunsCount,
    totalPages,
    inputSearchStatus,
    inputSearchProgress,
    unsearchableRuns,
    visibleRuns,
    childLoadStates,
    childLoadErrors,
    handleLoadSubRuns,
    setSelectedWorkflowId,
    setRunsPerPage,
    setPage,
    setStatusFilter,
    setInputFilterVisible,
    setInputFilterPath,
    setInputFilterOperator,
    setInputFilterValue,
    handleApplyInputFilter,
    handleClearInputFilter,
    handleStopInputSearch,
    handleDeleteRecording,
  } = useRunRecordingsController(isOpen || isRetained, resetToken, initialProject);

  const hierarchyScope = JSON.stringify([
    resetToken,
    refreshToken,
    selectedWorkflowId,
    page,
    runsPerPage,
    statusFilter,
    appliedInputFilter,
  ]);
  const [familyView, setFamilyView] = useState(() => ({
    scope: hierarchyScope,
    keys: new Set<string>(),
    subRunOrders: {} as Record<string, RecordingSubRunOrder>,
  }));
  const { keys: expandedFamilyKeys, subRunOrders } = useMemo(
    () => (familyView.scope === hierarchyScope ? familyView : { keys: new Set<string>(), subRunOrders: {} }),
    [familyView, hierarchyScope],
  );
  useEffect(() => {
    setFamilyView((current) =>
      current.scope === hierarchyScope ? current : { scope: hierarchyScope, keys: new Set<string>(), subRunOrders: {} },
    );
  }, [hierarchyScope]);
  const handleToggleFamily = useCallback(
    (key: string) => {
      void handleLoadSubRuns(key);
      setFamilyView((current) => {
        const keys = new Set(current.scope === hierarchyScope ? current.keys : []);
        const retrying = visibleRuns.some(
          (run) =>
            `correlation:${run.executionIdentity?.correlationId}` === key && childLoadStates?.[run.id] === 'failed',
        );
        if (keys.has(key) && !retrying) keys.delete(key);
        else keys.add(key);
        return {
          scope: hierarchyScope,
          keys,
          subRunOrders: current.scope === hierarchyScope ? current.subRunOrders : {},
        };
      });
    },
    [hierarchyScope, handleLoadSubRuns, visibleRuns, childLoadStates],
  );
  const handleSortSubRuns = useCallback(
    (key: string, order: RecordingSubRunOrder) => {
      setFamilyView((current) => {
        const isCurrentScope = current.scope === hierarchyScope;
        const orders = isCurrentScope ? current.subRunOrders : {};
        if (isCurrentScope && (orders[key] ?? 'chronological') === order) return current;
        return {
          scope: hierarchyScope,
          keys: isCurrentScope ? current.keys : new Set<string>(),
          subRunOrders: { ...orders, [key]: order },
        };
      });
    },
    [hierarchyScope],
  );

  useEffect(() => {
    onFoundCountChange(filteredRunsCount);
  }, [filteredRunsCount, onFoundCountChange]);

  useEffect(() => {
    openingAttemptRef.current += 1;
    setOpeningRecordingId(null);
    setOpeningError(null);

    return () => {
      openingAttemptRef.current += 1;
    };
  }, [isOpen, resetToken, refreshToken]);

  const workflowOptions = useMemo<RecordingWorkflowOption[]>(
    () => [
      {
        label: 'Any',
        value: '',
        description: 'Runs across all projects',
        endpoint: '',
        statusLabel: '',
        runCount: allWorkflowsRunsCount,
      },
      ...workflows.map((workflow) => {
        const endpoint = getWorkflowEndpoint(workflow);
        const statusLabel = getWorkflowProjectStatusLabel(workflow.project.settings.status);

        return {
          label: workflow.project.name,
          value: workflow.workflowId,
          description: workflow.latestRunAt
            ? `Last run ${formatTimestamp(workflow.latestRunAt)}`
            : allWorkflowsRunsCount === null
              ? ''
              : 'No recorded runs yet',
          endpoint,
          runCount: allWorkflowsRunsCount === null ? null : workflow.totalRuns,
          statusLabel,
        };
      }),
    ],
    [allWorkflowsRunsCount, workflows],
  );

  const selectedWorkflowEndpoint = selectedWorkflow ? getWorkflowEndpoint(selectedWorkflow) : '';
  const selectedWorkflowStatusLabel = selectedWorkflow
    ? getWorkflowProjectStatusLabel(selectedWorkflow.project.settings.status)
    : '';
  const handleExplicitClose = useCallback(() => {
    handleStopInputSearch();
    onClose();
  }, [handleStopInputSearch, onClose]);
  const handleOpenRecording = useCallback(
    async (recordingId: string) => {
      if (openingRecordingId) {
        return;
      }

      const attempt = openingAttemptRef.current + 1;
      openingAttemptRef.current = attempt;
      setOpeningRecordingId(recordingId);
      setOpeningError(null);
      const result = await onOpenRecording(recordingId);
      if (openingAttemptRef.current !== attempt) {
        return;
      }

      if (result.opened) {
        onDismiss();
        return;
      }

      setOpeningRecordingId(null);
      setOpeningError(result.error);
    },
    [onDismiss, onOpenRecording, openingRecordingId],
  );

  if (!isOpen) {
    return null;
  }

  return (
    <ModalTransition>
      <ModalDialog testId="run-recordings-modal" height="calc(100vh - 40px)" label="Run recordings" onClose={onDismiss}>
        <ModalBody>
          <div className="project-settings-modal-shell run-recordings-shell" aria-busy={openingRecordingId !== null}>
            <div className="project-settings-modal-header-row run-recordings-header-row">
              <div className="project-settings-modal-heading run-recordings-heading">
                <div className="run-recordings-title-row">
                  <div className="project-settings-modal-title run-recordings-title">Run recordings</div>
                  <button
                    type="button"
                    className="run-recordings-refresh-button"
                    aria-label="Refresh run recordings"
                    title="Refresh run recordings"
                    disabled={openingRecordingId !== null || deletingRecordingId !== null}
                    onClick={refresh}
                  >
                    <RefreshIcon label="" size="small" />
                  </button>
                </div>
                <RecordingWorkflowSelect
                  workflowOptions={workflowOptions}
                  selectedWorkflowId={selectedWorkflowId}
                  isLoading={workflowsLoading}
                  error={catalogError}
                  onRetry={retryCatalog}
                  onSelectWorkflow={(workflowId) => {
                    setSelectedWorkflowId(workflowId);
                    setPage(1);
                  }}
                />
              </div>
              <button
                type="button"
                className="project-settings-close-button"
                onClick={handleExplicitClose}
                aria-label="Close run recordings"
              >
                &times;
              </button>
            </div>

            <div className="project-settings-modal-content run-recordings-content">
              {error || openingError ? (
                <div className="project-settings-error run-recordings-error" role="alert">
                  {openingError ?? error}
                </div>
              ) : null}
              {Object.entries(childLoadErrors).map(([recordingId, message]) => (
                <div key={recordingId} className="project-settings-error run-recordings-error" role="alert">
                  {message}
                </div>
              ))}

              <div className="run-recordings-layout">
                {selectedWorkflow || !selectedWorkflowId ? (
                  <RecordingRunsTable
                    expandedFamilyKeys={expandedFamilyKeys}
                    onToggleFamily={handleToggleFamily}
                    subRunOrders={subRunOrders}
                    onSortSubRuns={handleSortSubRuns}
                    childLoadStates={childLoadStates}
                    selectedWorkflow={selectedWorkflow}
                    selectedWorkflowEndpoint={selectedWorkflowEndpoint}
                    selectedWorkflowStatusLabel={selectedWorkflowStatusLabel}
                    overallRunsCount={overallRunsCount}
                    badRunsCount={badRunsCount}
                    filteredRunsCount={filteredRunsCount}
                    unsearchableRuns={unsearchableRuns}
                    inputSearchStatus={inputSearchStatus}
                    inputSearchProgress={inputSearchProgress}
                    page={page}
                    runsPerPage={runsPerPage}
                    statusFilter={statusFilter}
                    inputFilterVisible={inputFilterVisible}
                    inputFilterPath={inputFilterPath}
                    inputFilterOperator={inputFilterOperator}
                    inputFilterValue={inputFilterValue}
                    appliedInputFilter={appliedInputFilter}
                    inputFilterError={inputFilterError}
                    runsLoading={runsLoading}
                    visibleRuns={visibleRuns}
                    deletingRecordingId={deletingRecordingId}
                    openingRecordingId={openingRecordingId}
                    onSetStatusFilter={setStatusFilter}
                    onSetInputFilterVisible={setInputFilterVisible}
                    onSetInputFilterPath={setInputFilterPath}
                    onSetInputFilterOperator={setInputFilterOperator}
                    onSetInputFilterValue={setInputFilterValue}
                    onApplyInputFilter={handleApplyInputFilter}
                    onClearInputFilter={handleClearInputFilter}
                    onStopInputSearch={handleStopInputSearch}
                    onSetPage={setPage}
                    onDeleteRecording={(recordingId) => {
                      void handleDeleteRecording(recordingId);
                    }}
                    onOpenRecording={(recordingId) => {
                      void handleOpenRecording(recordingId);
                    }}
                  />
                ) : null}
              </div>
            </div>
            <div className="run-recordings-footer">
              <div className="run-recordings-page-size">
                <span className="run-recordings-field-label">Per page</span>
                <SegmentedControl label="Runs per page">
                  {runsPerPageOptions.map((option) => (
                    <SegmentedControlButton
                      key={option}
                      selected={runsPerPage === option}
                      onClick={() => {
                        setRunsPerPage(option);
                        setPage(1);
                      }}
                    >
                      {option}
                    </SegmentedControlButton>
                  ))}
                </SegmentedControl>
              </div>
              {!appliedInputFilter && filteredRunsCount !== null && filteredRunsCount > 0 && totalPages > 1 ? (
                <nav className="run-recordings-pagination-footer" aria-label="Recording pages">
                  <button
                    type="button"
                    className="run-recordings-page-button"
                    onClick={() => setPage((current) => Math.max(1, current - 1))}
                    disabled={page <= 1 || runsLoading}
                  >
                    Previous
                  </button>
                  <div className="run-recordings-page-status">
                    Page {page} of {totalPages}
                  </div>
                  <button
                    type="button"
                    className="run-recordings-page-button"
                    onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
                    disabled={page >= totalPages || runsLoading}
                  >
                    Next
                  </button>
                </nav>
              ) : null}
            </div>
          </div>
        </ModalBody>
      </ModalDialog>
    </ModalTransition>
  );
};
