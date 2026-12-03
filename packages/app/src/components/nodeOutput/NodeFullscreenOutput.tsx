import { css } from '@emotion/react';
import { type ChartNode, type LLMChatV2Node, type ProcessId } from '@valerypopoff/rivet2-core';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { type FC, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useToggle } from 'ahooks';
import { useNodeIO } from '../../hooks/useGetNodeIO.js';
import { useStableCallback } from '../../hooks/useStableCallback.js';
import { useUnknownNodeComponentDescriptorFor } from '../../hooks/useNodeTypes.js';
import { useDependsOnPlugins } from '../../hooks/useDependsOnPlugins.js';
import { type HorizontalModalBounds } from '../../utils/fullScreenModalBounds.js';
import { promptDesignerAttachedChatNodeState } from '../../state/promptDesigner.js';
import { graphMetadataState, graphState, nodesByIdState } from '../../state/graph.js';
import {
  getLLMChatOutputHistorySelectionKey,
  lastRunDataState,
  resolvedGraphSelectionState,
  selectedLLMChatOutputPageState,
  selectedProcessPageState,
} from '../../state/dataFlow.js';
import { showNodeRunDurationsState } from '../../state/settings.js';
import {
  filterProcessDataForSelection,
  getSelectedProcessPageIndex,
} from '../../state/selectors/executionSelectors.js';
import { hoveringNodeState } from '../../state/graphBuilder.js';
import {
  clearInvalidFullscreenOutputSelectionState,
  closeFullscreenOutputSelectionState,
  fullscreenOutputSelectionState,
} from '../../state/fullscreenOutput.js';
import { fullscreenOutputModalBoundsState, overlayOpenState } from '../../state/ui.js';
import { useDataRefs } from '../../providers/ProvidersContext.js';
import { FullScreenModal } from '../FullScreenModal.js';
import { AgentResponseInspector } from '../agentTrace/AgentResponseInspector.js';
import { buildModelInvocationTrace, hasModelResponseInspector } from '../agentTrace/agentTraceViewModel.js';
import { CodeNodeErrorOutput } from '../nodes/CodeNode.js';
import { OUTPUT_NAVIGATION_ITEM_ATTRIBUTE } from '../renderDataValue/outputNavigationItems.js';
import { MATCH_ACTIVE_CLASS, MATCH_CLASS } from './fullscreenOutputSearch.js';
import { FullscreenNodeOutputToolbar } from './FullscreenNodeOutputToolbar.js';
import { FullscreenOutputSearchContext } from './FullscreenOutputSearchContext.js';
import {
  getStopWatchingStreamingOutputPresentation,
  getStreamingOutputWatchTerminalPageIndex,
} from './streamingOutputWatchPresentation.js';
import { copyOutputJson, copyOutputValue } from './nodeOutputCopyActions.js';
import { NodeOutputPager } from './NodeOutputPager.js';
import { LLMChatOutputHistoryPager } from './LLMChatOutputHistoryPager.js';
import { LLMChatSplitOutputHistory } from './LLMChatSplitOutputHistory.js';
import { DebuggerOmissionNotice } from './NodeOutputContentState.js';
import { renderNodeOutputBody } from './renderNodeOutputBody.js';
import {
  NodeRunDurationMeta,
  NodeRunDurationSummaryMeta,
  shouldShowNodeRunDurationMeta,
  shouldShowNodeRunDurationSummary,
} from './NodeRunDurationMeta.js';
import { useFullscreenOutputSearch } from './useFullscreenOutputSearch.js';
import { useFullscreenOutputKeyboardNavigation } from './fullscreenOutputKeyboardNavigation.js';
import {
  createFullscreenNodeOutputViewModel,
  getNodeOutputCopySource,
  getSelectedNodeOutputProcess,
} from './nodeOutputViewModel.js';
import {
  getLLMChatSplitOutputHistoryPresentationData,
  getSelectedLLMChatOutputHistoryData,
  shouldShowLLMChatOutputHistoryPager,
} from '../../utils/llmChatOutputHistory.js';
import { getStreamingOutputWatchBranchNodeIds } from '../nodeCanvas/streamingOutputWatchWireState.js';

export const FullscreenNodeOutputModalRenderer: FC = () => {
  useDependsOnPlugins();

  const selection = useAtomValue(fullscreenOutputSelectionState);
  const clearInvalidSelection = useSetAtom(clearInvalidFullscreenOutputSelectionState);
  const closeSelection = useSetAtom(closeFullscreenOutputSelectionState);
  const setHoveringNode = useSetAtom(hoveringNodeState);
  const nodesById = useAtomValue(nodesByIdState);
  const graphId = useAtomValue(graphMetadataState)?.id;
  const node = selection && selection.graphId === graphId ? nodesById[selection.nodeId] : undefined;

  // Capture this owner, rather than redirecting a late close to the latest tab.
  const handleCloseFullscreenModal = useCallback(() => {
    if (!selection || !closeSelection(selection)) return;
    setHoveringNode((hoveringNodeId) => (hoveringNodeId === selection.nodeId ? undefined : hoveringNodeId));
  }, [closeSelection, selection, setHoveringNode]);

  useEffect(() => {
    if (selection && !node) {
      clearInvalidSelection(selection);
    }
  }, [clearInvalidSelection, node, selection]);

  if (!selection || !node) {
    return null;
  }

  return (
    <ResizableNodeFullscreenOutputModal
      key={JSON.stringify([selection.projectId, selection.bindingToken, selection.graphId, selection.nodeId])}
      node={node}
      onClose={handleCloseFullscreenModal}
    />
  );
};

const ResizableNodeFullscreenOutputModal: FC<{ node: ChartNode; onClose: () => void }> = ({ node, onClose }) => {
  const [fullscreenOutputModalBounds, setFullscreenOutputModalBounds] = useAtom(fullscreenOutputModalBoundsState);
  const handleFullscreenOutputModalBoundsChange = useStableCallback((bounds: HorizontalModalBounds) => {
    setFullscreenOutputModalBounds(bounds);
  });

  return (
    <FullScreenModal
      isOpen
      horizontalBounds={fullscreenOutputModalBounds}
      onClose={onClose}
      onHorizontalBoundsChange={handleFullscreenOutputModalBoundsChange}
      testId="fullscreen-output-modal"
    >
      <NodeFullscreenOutput node={node} />
    </FullScreenModal>
  );
};

const fullscreenOutputCss = css`
  position: relative;
  min-height: 100%;
  display: flex;
  min-width: 0;
  flex-direction: column;

  /* This is a programmatic keyboard-navigation target, not a visible control. */
  &:focus {
    outline: none;
  }

  .fullscreen-header {
    position: sticky;
    top: var(--fullscreen-modal-vertical-inset);
    z-index: 1;
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    /* Transparent space must not block output controls scrolled beneath it. */
    pointer-events: none;

    > * {
      pointer-events: auto;
    }
  }

  .picker {
    border: 1px solid var(--grey-darkish);
    background: var(--grey-darker);
    display: inline-flex;
    gap: 0;
    border-radius: 8px;
    corner-shape: squircle;
    @supports not (corner-shape: squircle) {
      border-radius: 4px;
    }
    box-shadow: none;
    margin-bottom: 8px;

    .picker-left,
    .picker-right {
      display: flex;
      align-items: center;
      justify-content: center;
      background: transparent;
      cursor: pointer;
      border: 0;
      margin: 0;
      padding: 0;
      width: 32px;
      height: 32px;

      &:hover {
        background: rgba(255, 255, 255, 0.1);
      }
    }

    .picker-left {
      border-right: 1px solid rgba(255, 255, 255, 0.1);
    }

    .picker-right {
      border-left: 1px solid rgba(255, 255, 255, 0.1);
    }

    .picker-page {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 32px;
      height: 32px;
    }
  }

  .fullscreen-output-body {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    box-sizing: border-box;
    padding-bottom: calc(24px * var(--ui-font-scale));
  }

  .fullscreen-output-pagers {
    display: flex;
    gap: 8px;
    min-width: 0;

    .picker {
      flex: 0 0 auto;
    }

    .picker.llm-chat-output-history-pager.compact {
      max-width: min(320px, 34vw);

      .picker-page.llm-chat-output-history-pager-label {
        flex: 1 1 auto;
        min-width: 0;
        width: auto;
        overflow: hidden;
        padding: 0 10px;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }
  }

  .fullscreen-output-body.wrap-lines .pre-wrap,
  .fullscreen-output-body.markdown-lines .rivet-markdown-output.markdown-body pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    overflow-x: visible;
  }

  .fullscreen-output-body.wrap-lines .rendered-object-type pre {
    white-space: pre-wrap;
    overflow-wrap: break-word;
    word-break: normal;
    overflow-x: visible;
  }

  .fullscreen-output-body.no-wrap-lines .pre-wrap,
  .fullscreen-output-body.no-wrap-lines .rendered-object-type pre {
    white-space: pre;
    overflow-wrap: normal;
    overflow-x: visible;
  }

  .fullscreen-output-warnings {
    border-top: 1px solid var(--grey-light);
    color: var(--foreground-bright);
    font-size: var(--ui-font-size-sm);
    line-height: 1.4;
    margin-top: 16px;
    padding-top: 12px;
  }

  .fullscreen-output-warning + .fullscreen-output-warning {
    margin-top: 8px;
  }

  .node-output-error-message {
    /* The red system-error background is sufficient; a border competes with
       the normal output sections below it. */
    background: var(--node-output-error-bg);
    border-radius: 4px;
    color: var(--foreground-bright);
    margin-bottom: 16px;
    overflow-wrap: anywhere;
    padding: 12px;
    white-space: pre-wrap;
  }

  .node-output-error-message:last-child {
    margin-bottom: 0;
  }

  .${MATCH_CLASS} {
    background: rgba(255, 214, 10, 0.3);
    border-radius: 4px;
    corner-shape: squircle;
    @supports not (corner-shape: squircle) {
      border-radius: 2px;
    }
  }

  .${MATCH_ACTIVE_CLASS} {
    background: rgba(255, 214, 10, 0.75);
    color: #000;
  }
`;

const NodeFullscreenOutput: FC<{ node: ChartNode }> = ({ node }) => {
  const dataRefs = useDataRefs();
  const output = useAtomValue(lastRunDataState(node.id));
  const [selectedPage, setSelectedPage] = useAtom(selectedProcessPageState(node.id));
  const graphSelectionOptions = useAtomValue(resolvedGraphSelectionState);
  const showNodeRunDurations = useAtomValue(showNodeRunDurationsState);
  const graph = useAtomValue(graphState);
  const [isInspectorOpen, setInspectorOpen] = useState(false);

  const streamingWatchBranchNodeIds = useMemo(() => getStreamingOutputWatchBranchNodeIds(graph), [graph]);
  const isStreamingWatchBranchNode = streamingWatchBranchNodeIds.has(node.id);
  const isStreamingWatchStop = isStreamingWatchBranchNode && node.type === 'stopWatchingStreamingOutput';

  const filteredOutput = useMemo(
    () => filterProcessDataForSelection({ ...graphSelectionOptions, processData: output }),
    [graphSelectionOptions, output],
  );
  // Stop is the one-time exit from repeated work. Its presentation is the
  // accepted terminal value, not a pager of losing/cancelled child attempts.
  const presentationOutput = isStreamingWatchStop
    ? getStopWatchingStreamingOutputPresentation(filteredOutput)
    : filteredOutput;
  const terminalPageIndex = isStreamingWatchBranchNode
    ? getStreamingOutputWatchTerminalPageIndex(presentationOutput)
    : undefined;
  const presentationSelectedPage = isStreamingWatchStop
    ? 'latest'
    : selectedPage === 'latest' && terminalPageIndex != null
      ? terminalPageIndex
      : selectedPage;
  const selectedPageIndex = getSelectedProcessPageIndex(presentationOutput, presentationSelectedPage);
  const displaySelectedPage: number | 'latest' =
    presentationSelectedPage === 'latest' ? 'latest' : selectedPageIndex ?? presentationSelectedPage;
  const selectedProcessData = useMemo(
    () => getSelectedNodeOutputProcess(presentationOutput ?? [], presentationSelectedPage),
    [presentationOutput, presentationSelectedPage],
  );
  const llmChatHistorySelectionKey = getLLMChatOutputHistorySelectionKey(
    node.id,
    selectedProcessData?.processId ?? ('no-process' as ProcessId),
    0,
  );
  const [selectedLLMChatOutputPage, setSelectedLLMChatOutputPage] = useAtom(
    selectedLLMChatOutputPageState(llmChatHistorySelectionKey),
  );
  const selectedPresentationData = useMemo(
    () =>
      selectedProcessData && node.type === 'llmChatV2'
        ? getLLMChatSplitOutputHistoryPresentationData(selectedProcessData.data, node.isSplitRun === true)
        : selectedProcessData?.data,
    [node.isSplitRun, node.type, selectedProcessData],
  );
  const hasSelectedSplitOutputData = selectedPresentationData?.splitOutputData != null;
  const displayedOutput = useMemo(() => {
    if (!selectedProcessData || !presentationOutput) {
      return presentationOutput;
    }

    return presentationOutput.map((process) => {
      if (process.processId !== selectedProcessData.processId) {
        return process;
      }

      const presentationData = selectedPresentationData ?? process.data;
      return {
        ...process,
        data: hasSelectedSplitOutputData
          ? presentationData
          : getSelectedLLMChatOutputHistoryData({
              data: presentationData,
              selectedPage: selectedLLMChatOutputPage,
            }),
      };
    });
  }, [
    hasSelectedSplitOutputData,
    presentationOutput,
    selectedLLMChatOutputPage,
    selectedPresentationData,
    selectedProcessData,
  ]);

  const { FullscreenOutput, Output, OutputSimple, FullscreenOutputSimple, defaultRenderMarkdown, getCopyValueData } =
    useUnknownNodeComponentDescriptorFor(node);

  const [wrapLines, toggleWrapLines] = useToggle(true);
  const [renderMarkdown, toggleRenderMarkdown] = useToggle(defaultRenderMarkdown ?? false);

  const setOverlayOpen = useSetAtom(overlayOpenState);
  const setPromptDesignerAttachedNode = useSetAtom(promptDesignerAttachedChatNodeState);

  const io = useNodeIO(node.id);

  const outputViewModel = useMemo(
    () =>
      createFullscreenNodeOutputViewModel({
        nodeType: node.type,
        processData: displayedOutput,
        selectedPage: presentationSelectedPage,
        dataRefs,
        showNodeRunDuration: showNodeRunDurations,
      }),
    [dataRefs, displayedOutput, node.type, presentationSelectedPage, showNodeRunDurations],
  );
  const { data, processId } = outputViewModel;
  const responseTrace = useMemo(
    () => buildModelInvocationTrace(node, selectedProcessData),
    [node, selectedProcessData],
  );
  const llmChatOutputHistory =
    node.type === 'llmChatV2' && !hasSelectedSplitOutputData
      ? selectedProcessData?.data.llmChatOutputHistory?.[0] ?? []
      : [];
  const forceLlmChatOutputHistoryPager = shouldShowLLMChatOutputHistoryPager({
    entries: llmChatOutputHistory,
    hasTerminalOutput: selectedProcessData?.data.outputData != null,
  });
  const showLiveLlmChatOutputHistoryPage =
    selectedProcessData?.data.status?.type === 'running' && selectedProcessData.data.outputData != null;
  const hasLlmChatOutputHistoryPager =
    llmChatOutputHistory.length > 0 &&
    (llmChatOutputHistory.length > 1 || forceLlmChatOutputHistoryPager || showLiveLlmChatOutputHistoryPage);
  const llmChatOutputHistoryPager = hasLlmChatOutputHistoryPager ? (
    <LLMChatOutputHistoryPager
      compact
      entries={llmChatOutputHistory}
      forceVisible={forceLlmChatOutputHistoryPager}
      showLivePage={showLiveLlmChatOutputHistoryPage}
      selectedPage={selectedLLMChatOutputPage}
      onSelectPage={setSelectedLLMChatOutputPage}
    />
  ) : null;

  const handleOpenPromptDesigner = () => {
    if (!processId) {
      return;
    }

    setOverlayOpen('promptDesigner');
    setPromptDesignerAttachedNode({
      nodeId: node.id,
      processId,
    });
  };

  const copySource = getNodeOutputCopySource(outputViewModel.content);
  const handleCopyToClipboard = useStableCallback(() =>
    copyOutputValue(copySource, dataRefs, getCopyValueData, io.outputDefinitions),
  );
  const handleCopyToClipboardJson = useStableCallback(() => copyOutputJson(copySource, dataRefs));
  const durationSummaryKey = useMemo(
    () =>
      presentationOutput
        ?.map(
          (process) =>
            `${process.processId}:${process.data.status?.type ?? ''}:${process.data.durationMs ?? ''}:${JSON.stringify(
              process.data.splitRunDurationMs ?? {},
            )}`,
        )
        .join('|') ?? '',
    [presentationOutput],
  );
  const contentVersion = useMemo(
    () => ({
      data,
      durationSummaryKey,
      processId,
      renderMarkdown,
      selectedPage: displaySelectedPage,
      selectedLLMChatOutputPage,
      showNodeRunDurations,
    }),
    [
      data,
      displaySelectedPage,
      durationSummaryKey,
      processId,
      renderMarkdown,
      selectedLLMChatOutputPage,
      showNodeRunDurations,
    ],
  );
  const {
    contextValue: fullscreenOutputSearchContext,
    currentMatchIndex,
    fullscreenOutputBodyRef,
    goToNextMatch,
    goToPreviousMatch,
    handleSearchInputKeyDown,
    query,
    searchInputRef,
    setQuery,
    totalMatchCount,
  } = useFullscreenOutputSearch({
    contentKey: contentVersion,
  });
  const fullscreenOutputRootRef = useRef<HTMLDivElement>(null);
  useFullscreenOutputKeyboardNavigation(fullscreenOutputBodyRef, fullscreenOutputRootRef);

  const prevPage = useStableCallback(() => {
    if (!presentationOutput) {
      return;
    }
    setSelectedPage((page) => {
      const pageForPresentation = page === 'latest' && terminalPageIndex != null ? terminalPageIndex : page;
      const pageNum = getSelectedProcessPageIndex(presentationOutput, pageForPresentation) ?? 0;
      return pageNum > 0 ? pageNum - 1 : pageNum;
    });
  });

  const nextPage = useStableCallback(() => {
    if (!presentationOutput) {
      return;
    }
    setSelectedPage((page) => {
      const pageForPresentation = page === 'latest' && terminalPageIndex != null ? terminalPageIndex : page;
      const pageNum = getSelectedProcessPageIndex(presentationOutput, pageForPresentation) ?? 0;
      const nextPage = pageNum + 1;
      if (nextPage >= presentationOutput.length) {
        return pageNum;
      }
      if (terminalPageIndex != null) {
        return nextPage === terminalPageIndex ? 'latest' : nextPage;
      }
      return isStreamingWatchBranchNode && nextPage === presentationOutput.length - 1 ? 'latest' : nextPage;
    });
  });

  const firstPage = useStableCallback(() => {
    setSelectedPage(0);
  });

  const lastPage = useStableCallback(() => {
    if (!presentationOutput?.length) {
      return;
    }

    setSelectedPage(presentationOutput.length - 1);
  });

  if (outputViewModel.kind === 'empty') {
    return null;
  }

  const { content, data: selectedData } = outputViewModel;
  const showDurationSummary = shouldShowNodeRunDurationSummary(node.type, presentationOutput, showNodeRunDurations);
  const showDurationMeta =
    !showDurationSummary && shouldShowNodeRunDurationMeta(node.type, selectedData, showNodeRunDurations);

  let outputBody: ReactNode;

  if (content.kind === 'code-error') {
    outputBody = (
      <>
        {showDurationSummary && presentationOutput && (
          <NodeRunDurationSummaryMeta processData={presentationOutput} hasBody />
        )}
        {showDurationMeta && <NodeRunDurationMeta data={selectedData} hasBody />}
        <CodeNodeErrorOutput data={selectedData} />
      </>
    );
  } else if (content.kind === 'generic-error') {
    outputBody = (
      <div className="errored">
        {showDurationSummary && presentationOutput && (
          <NodeRunDurationSummaryMeta processData={presentationOutput} hasBody />
        )}
        {showDurationMeta && <NodeRunDurationMeta data={selectedData} hasBody />}
        <div className="node-output-error-message" {...{ [OUTPUT_NAVIGATION_ITEM_ATTRIBUTE]: '' }}>
          {content.error}
        </div>
      </div>
    );
  } else {
    const body = renderNodeOutputBody({
      FullscreenOutput,
      Output,
      OutputSimple,
      FullscreenOutputSimple,
      node,
      data: selectedData,
      definitions: io.outputDefinitions,
      isCompact: false,
      renderMarkdown,
      renderMode: 'expanded-preview',
      allowLargeStoredValueActions: true,
      autoCollapseLlmChatDiagnosticOutputs: node.type === 'llmChatV2',
      wrapLines,
      renderSplitOutput:
        node.type === 'llmChatV2' && hasSelectedSplitOutputData && selectedProcessData
          ? ({ splitIndex, outputs }) => (
              <LLMChatSplitOutputHistory
                entries={selectedProcessData.data.llmChatOutputHistory?.[splitIndex]}
                hasTerminalOutput={selectedProcessData.data.splitOutputData?.[splitIndex] != null}
                isRunning={selectedProcessData.data.status?.type === 'running'}
                latestOutputs={outputs}
                nodeId={node.id}
                processId={selectedProcessData.processId}
                renderOutputs={(selectedOutputs) =>
                  renderNodeOutputBody({
                    FullscreenOutput,
                    Output,
                    OutputSimple,
                    FullscreenOutputSimple,
                    node,
                    data: { ...selectedData, outputData: selectedOutputs, splitOutputData: undefined },
                    definitions: io.outputDefinitions,
                    isCompact: false,
                    renderMarkdown,
                    renderMode: 'expanded-preview',
                    allowLargeStoredValueActions: true,
                    autoCollapseLlmChatDiagnosticOutputs: true,
                    wrapLines,
                  })
                }
                splitIndex={splitIndex}
              />
            )
          : undefined,
    });
    const hasBody = body != null;

    outputBody = (
      <>
        {showDurationSummary && presentationOutput && (
          <NodeRunDurationSummaryMeta processData={presentationOutput} hasBody={hasBody} />
        )}
        {showDurationMeta && <NodeRunDurationMeta data={selectedData} hasBody={hasBody} />}
        {content.kind === 'output' && content.errorMessage && (
          <div className="node-output-error-message" {...{ [OUTPUT_NAVIGATION_ITEM_ATTRIBUTE]: '' }}>
            {content.errorMessage}
          </div>
        )}
        {body}
        {content.warnings && (
          <div className="fullscreen-output-warnings">
            {content.warnings.map((warning) => (
              <div className="fullscreen-output-warning" key={warning} {...{ [OUTPUT_NAVIGATION_ITEM_ATTRIBUTE]: '' }}>
                {warning}
              </div>
            ))}
          </div>
        )}
      </>
    );
  }

  return (
    <div ref={fullscreenOutputRootRef} css={fullscreenOutputCss} tabIndex={-1}>
      <header className="fullscreen-header">
        <div className="fullscreen-output-pagers">
          {outputViewModel.totalPages > 1 && (
            <NodeOutputPager
              labelledPage={terminalPageIndex == null ? undefined : { index: terminalPageIndex, label: 'Terminal' }}
              selectedPage={displaySelectedPage}
              totalPages={outputViewModel.totalPages}
              onPrevPage={prevPage}
              onNextPage={nextPage}
              onFirstPage={firstPage}
              onLastPage={lastPage}
            />
          )}
          {llmChatOutputHistoryPager}
        </div>
        <FullscreenNodeOutputToolbar
          wrapLines={wrapLines}
          renderMarkdown={renderMarkdown}
          onToggleWrapLines={toggleWrapLines.toggle}
          onToggleRenderMarkdown={toggleRenderMarkdown.toggle}
          query={query}
          onQueryChange={setQuery}
          currentMatchIndex={currentMatchIndex}
          totalMatchCount={totalMatchCount}
          onPreviousMatch={goToPreviousMatch}
          onNextMatch={goToNextMatch}
          searchInputRef={searchInputRef}
          onSearchInputKeyDown={handleSearchInputKeyDown}
          onCopyValue={handleCopyToClipboard}
          onCopyJson={handleCopyToClipboardJson}
          onOpenPromptDesigner={
            node.type === 'llmChatV2' && (node as LLMChatV2Node).data.configurationMode !== 'profile'
              ? handleOpenPromptDesigner
              : undefined
          }
          onInspectResponse={hasModelResponseInspector(node) ? () => setInspectorOpen(true) : undefined}
        />
      </header>

      <FullscreenOutputSearchContext.Provider value={fullscreenOutputSearchContext}>
        <div
          ref={fullscreenOutputBodyRef}
          className={`fullscreen-output-body ${wrapLines ? 'wrap-lines' : 'no-wrap-lines'}${
            renderMarkdown ? ' markdown-lines' : ''
          }`}
        >
          {selectedData.diagnosticsIncomplete && <DebuggerOmissionNotice />}
          {outputBody}
        </div>
      </FullscreenOutputSearchContext.Provider>
      {isInspectorOpen && (
        <AgentResponseInspector trace={responseTrace} onClose={() => setInspectorOpen(false)} renderInPortal />
      )}
    </div>
  );
};
