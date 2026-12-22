import Button from '@atlaskit/button';
import Select from '@atlaskit/select';
import { css } from '@emotion/react';
import { atom, useAtom, useAtomValue } from 'jotai';
import { useEffect, useMemo, useRef, useState, type FC } from 'react';
import {
  isGraphBuilderTerminalViewState,
  type GraphBuilderSessionViewState,
} from '../features/graphBuilder/sessionController.js';
import {
  isGraphBuilderSessionWorking,
  selectGraphBuilderSessionState,
} from '../features/graphBuilder/sessionPresentation.js';
import { MAX_ADDITIONAL_GRAPHS, type GraphBuilderEditScope } from '../features/graphBuilder/editScope.js';
import { MAX_EXAMPLE_BYTES, parseGraphBuilderExamples } from '../features/graphBuilder/exampleContracts.js';
import { useLegacyAiGraphBuilder } from '../hooks/useAiGraphBuilder.js';
import { useCenterViewOnGraph } from '../hooks/useCenterViewOnGraph.js';
import { usePlanBGraphBuilder } from '../hooks/usePlanBGraphBuilder.js';
import { aiAssistCustomModelState, aiAssistCustomProviderBaseURLState, selectedAssistModelState } from '../state/ai.js';
import { graphState } from '../state/graph.js';
import { selectedNodesState } from '../state/graphBuilder.js';
import { projectState } from '../state/savedGraphs.js';
import { getProjectGraphSelectorOptions, type GraphSelectorOption } from '../utils/graphSelectorOptions.js';
import { graphBuilderImplementationModeState, type GraphBuilderImplementationMode } from '../state/graphBuilderAi.js';
import { resolveAiAssistModelSettings } from '../utils/aiAssistModelSettings.js';
import { wrapAsync } from '../utils/errorHandling.js';
import { AiAssistPromptModal } from './AiAssistPromptModal.js';
import { GraphBuilderWorkspace } from './GraphBuilderWorkspace.js';
import { GraphBuilderSessionPanel } from './GraphBuilderSessionPanel.js';

const exampleStyles = css`
  margin-top: 12px;
  font-size: var(--ui-font-size-sm);
  summary {
    cursor: pointer;
    font-weight: 600;
  }
  p {
    margin: 8px 0;
  }
  [role='alert'] {
    color: var(--error, #ff9184);
  }
`;

const feedbackStyles = css`
  min-height: calc(120px * var(--ui-font-scale));
  max-height: calc(240px * var(--ui-font-scale));
  width: 100%;
  box-sizing: border-box;
  overflow: auto;
  resize: vertical;
  border: 1px solid var(--grey);
  border-radius: var(--ui-button-radius);
  background: var(--grey-dark);
  color: var(--grey-light);
  font-family: var(--font-family-monospace);
  font-size: var(--ui-font-size-sm);
  line-height: 1.35;
  padding: calc(8px * var(--ui-font-scale));
  white-space: pre-wrap;
`;

export const showAiGraphCreatorInputState = atom(false);

export const AiGraphCreatorInput: FC = () => {
  const [feedbackItems, setFeedbackItems] = useState<string[]>([]);
  const [prompt, setPrompt] = useState('');
  const [exampleText, setExampleText] = useState('');
  const examples = useMemo(() => parseGraphBuilderExamples(exampleText), [exampleText]);
  const [reply, setReply] = useState('');
  const [show, setShow] = useAtom(showAiGraphCreatorInputState);
  const implementationMode = useAtomValue(graphBuilderImplementationModeState);
  const latchedModeRef = useRef<GraphBuilderImplementationMode>();
  const feedbackLogRef = useRef<HTMLTextAreaElement | null>(null);

  const selectedAssistModel = useAtomValue(selectedAssistModelState);
  const customAssistProviderBaseURL = useAtomValue(aiAssistCustomProviderBaseURLState);
  const customAssistModel = useAtomValue(aiAssistCustomModelState);
  const activeGraph = useAtomValue(graphState);
  const selectedNodes = useAtomValue(selectedNodesState);
  const [requestedScope, setRequestedScope] = useState<GraphBuilderEditScope>();
  const editScope: GraphBuilderEditScope =
    requestedScope ??
    (selectedNodes.length ? { kind: 'selected-nodes', nodeIds: selectedNodes } : { kind: 'current-graph' });
  const needsGraphs = editScope.kind === 'additional-graphs' && !editScope.graphIds.length;
  const centerViewOnGraph = useCenterViewOnGraph();

  const assistModel = resolveAiAssistModelSettings({
    customModel: customAssistModel,
    customProviderBaseURL: customAssistProviderBaseURL,
    selectedModel: selectedAssistModel,
  });
  const planB = usePlanBGraphBuilder();
  const planBState = planB.state;

  const legacy = useLegacyAiGraphBuilder({
    onFeedback: (feedback: string) => {
      setFeedbackItems((previous) => [...previous, feedback]);
    },
  });
  const legacyState = legacy.state;

  const resetPlanB = planB.reset;
  const resetLegacy = legacy.reset;
  useEffect(() => {
    if (show) {
      return;
    }
    void resetLegacy();
    void resetPlanB();
    latchedModeRef.current = undefined;
    setRequestedScope(undefined);
    setExampleText('');
    setReply('');
    setFeedbackItems([]);
  }, [resetLegacy, resetPlanB, show]);

  useEffect(() => {
    const log = feedbackLogRef.current;
    if (log) {
      log.scrollTop = log.scrollHeight;
    }
  }, [feedbackItems]);

  const runLegacyPrompt = async () => {
    setFeedbackItems([]);
    await legacy.start(prompt, assistModel);
  };

  const runPlanBPrompt = async () => {
    if (needsGraphs || !examples) return;
    setRequestedScope(editScope);
    await planB.start(prompt, editScope, examples);
  };

  const runPrimaryAction = wrapAsync(async () => {
    const mode = latchedModeRef.current;
    if (!mode) {
      if (!prompt.trim() || assistModel.missingConfiguration) {
        return;
      }
      if (implementationMode === 'plan-b' && (needsGraphs || !examples)) return;
      latchedModeRef.current = implementationMode;
      if (implementationMode === 'legacy') {
        await runLegacyPrompt();
      } else {
        await runPlanBPrompt();
      }
      return;
    }

    if (mode === 'legacy') {
      if (!legacyState) {
        await legacy.start(prompt, assistModel);
      } else if (legacyState.status === 'ready-for-preview') {
        await legacy.apply();
      } else if (isGraphBuilderTerminalViewState(legacyState)) {
        await legacy.reset();
        latchedModeRef.current = undefined;
        setShow(false);
      }
      return;
    }
    if (!planBState) {
      await runPlanBPrompt();
      return;
    }
    if (planBState.status === 'awaiting-user' || (planBState.status === 'ready-for-preview' && reply.trim())) {
      const answer = reply.trim();
      if (!answer) return;
      setReply('');
      if (planBState.status === 'awaiting-user') await planB.resume(answer);
      else await planB.refine(answer);
      return;
    }
    if (planBState.status === 'ready-for-preview') {
      await planB.apply();
      return;
    }
    if (isGraphBuilderTerminalViewState(planBState)) {
      await planB.reset();
      latchedModeRef.current = undefined;
      setShow(false);
    }
  }, 'Run Graph Builder action');

  const cancelGeneration = wrapAsync(async () => {
    if (latchedModeRef.current === 'plan-b') {
      await planB.cancel();
    } else {
      await legacy.cancel();
    }
  }, 'Cancel Graph Builder');

  const closeModal = wrapAsync(async () => {
    const activeState = selectGraphBuilderSessionState(latchedModeRef.current, {
      legacy: legacyState,
      planB: planBState,
    });
    if (activeState?.status === 'committing') {
      return;
    }
    if (activeState && !isGraphBuilderTerminalViewState(activeState)) {
      const shouldDiscard = window.confirm('Discard the private Graph Builder draft and close?');
      if (!shouldDiscard) {
        return;
      }
      if (latchedModeRef.current === 'legacy') {
        await legacy.discard();
      } else {
        await planB.discard();
      }
    }
    await legacy.reset();
    await planB.reset();
    latchedModeRef.current = undefined;
    setShow(false);
  }, 'Close Graph Builder');

  const viewGraph = () => {
    centerViewOnGraph(activeGraph);
    closeModal();
  };

  const discardDraft = wrapAsync(async () => {
    if (latchedModeRef.current === 'legacy') {
      await legacy.discard();
    } else {
      await planB.discard();
    }
  }, 'Discard Graph Builder draft');

  const startOver = wrapAsync(async () => {
    const activeState = selectGraphBuilderSessionState(latchedModeRef.current, {
      legacy: legacyState,
      planB: planBState,
    });
    if (activeState?.status === 'ready-for-preview' && !window.confirm('Discard this private draft and start over?')) {
      return;
    }
    await legacy.reset();
    await planB.reset();
    latchedModeRef.current = undefined;
    setRequestedScope(undefined);
    setReply('');
  }, 'Start Graph Builder over');

  if (!show) {
    return null;
  }

  const mode = latchedModeRef.current;
  const activeState = selectGraphBuilderSessionState(mode, {
    legacy: legacyState,
    planB: planBState,
  });
  const isWorking = isGraphBuilderSessionWorking(activeState);
  const promptIsLocked = activeState != null;
  const primary = getPrimaryAction(activeState, {
    idle: mode == null,
    legacyRunning: mode === 'legacy' && isWorking,
    missingConfiguration: Boolean(assistModel.missingConfiguration),
    prompt,
    reply,
  });

  const footer = activeState ? (
    <GraphBuilderFooterActions
      onDiscard={discardDraft}
      onStartOver={startOver}
      onViewGraph={viewGraph}
      state={activeState}
    />
  ) : null;
  if ((mode ?? implementationMode) === 'plan-b') {
    return (
      <GraphBuilderWorkspace
        session={planB}
        model={planB.capturedModelDisplayName ?? assistModel.displayName}
        missingConfiguration={mode == null ? assistModel.missingConfiguration : undefined}
        onClose={closeModal}
        onCancel={cancelGeneration}
        onAction={runPrimaryAction}
        action={{ ...primary, disabled: primary.disabled || (mode == null && (needsGraphs || !examples)) }}
        prompt={prompt}
        setPrompt={setPrompt}
        reply={reply}
        setReply={setReply}
        footer={footer}
      >
        <GraphBuilderScopePicker scope={editScope} disabled={mode != null} onChange={setRequestedScope} />
        <details css={exampleStyles}>
          <summary>
            Test examples (optional)
            {examples?.length ? ' · ' + examples.length : !examples ? ' · Invalid JSON examples' : ''}
          </summary>
          <p>
            Use all input and output IDs of the active graph. Rivet can test small workflows and their local helpers
            using supported built-in nodes, including Compare and If Else. Code and external calls stay unverified.
            Example values stay out of the AI prompt.
          </p>
          <textarea
            aria-label="Test examples JSON"
            aria-invalid={!examples}
            css={feedbackStyles}
            disabled={mode != null}
            spellCheck={false}
            placeholder={'[{"inputs":{"input":"Ada"},"outputs":{"output":"Ada!"}}]'}
            value={exampleText}
            onChange={(event) => setExampleText(event.target.value)}
          />
          {!examples && (
            <div role="alert">
              Enter a JSON array of 1–8 examples up to {MAX_EXAMPLE_BYTES / 1024} KB. Each needs inputs and at least one
              expected output. Use strings, numbers, booleans or objects.
            </div>
          )}
        </details>
      </GraphBuilderWorkspace>
    );
  }

  return (
    <AiAssistPromptModal
      bodyExtra={
        <>
          {activeState && <GraphBuilderSessionPanel state={activeState} />}
          {feedbackItems.length > 0 && (
            <textarea
              aria-label="AI graph generation log"
              css={feedbackStyles}
              readOnly
              ref={feedbackLogRef}
              value={feedbackItems.join('\n')}
            />
          )}
        </>
      }
      footerExtra={footer}
      generateDisabled={primary.disabled}
      generateLabel={primary.label}
      isDisabled={promptIsLocked}
      isOpen={show}
      missingConfiguration={mode == null ? assistModel.missingConfiguration : undefined}
      modelDisplayName={legacy.capturedModelDisplayName ?? assistModel.displayName}
      onCancel={isWorking ? cancelGeneration : undefined}
      onClose={closeModal}
      onGenerate={runPrimaryAction}
      onPromptChange={setPrompt}
      placeholder="Describe the graph to create or edit..."
      prompt={prompt}
      title="Generate graph using AI"
      working={isWorking}
    />
  );
};

function getPrimaryAction(
  state: GraphBuilderSessionViewState | undefined,
  context: {
    idle: boolean;
    legacyRunning: boolean;
    missingConfiguration: boolean;
    prompt: string;
    reply: string;
  },
): { disabled: boolean; label: string } {
  if (context.legacyRunning) {
    return { disabled: true, label: 'Generating…' };
  }
  if (context.idle || !state) {
    return {
      disabled: context.missingConfiguration || !context.prompt.trim(),
      label: 'Generate',
    };
  }
  if (isGraphBuilderSessionWorking(state)) {
    return { disabled: true, label: 'Preparing draft…' };
  }
  if (state.status === 'awaiting-user') {
    return {
      disabled: !context.reply.trim(),
      label: 'Resume',
    };
  }
  if (state.status === 'ready-for-preview') {
    return { disabled: false, label: 'Apply' };
  }
  if (state.status === 'committing') {
    return { disabled: true, label: 'Applying…' };
  }
  return { disabled: false, label: 'Close' };
}

function GraphBuilderFooterActions({
  onDiscard,
  onStartOver,
  onViewGraph,
  state,
}: {
  onDiscard: () => void;
  onStartOver: () => void;
  onViewGraph: () => void;
  state: GraphBuilderSessionViewState;
}) {
  if (state.status === 'awaiting-user') {
    return <Button onClick={onDiscard}>Discard</Button>;
  }
  if (state.status === 'ready-for-preview') {
    return (
      <>
        <Button onClick={onDiscard}>Discard</Button>
        <Button onClick={onStartOver}>Start over</Button>
      </>
    );
  }
  if (state.status === 'committed') {
    return <Button onClick={onViewGraph}>View graph</Button>;
  }
  if (isGraphBuilderTerminalViewState(state)) {
    return <Button onClick={onStartOver}>Start over</Button>;
  }
  return null;
}
function GraphBuilderScopePicker({
  scope,
  disabled,
  onChange,
}: {
  scope: GraphBuilderEditScope;
  disabled: boolean;
  onChange: (scope: GraphBuilderEditScope) => void;
}) {
  const { graphs } = useAtomValue(projectState);
  const activeId = useAtomValue(graphState).metadata?.id;
  const selectedNodes = useAtomValue(selectedNodesState);
  const selection = scope.kind === 'selected-nodes' ? scope.nodeIds : selectedNodes;
  const options = useMemo(() => {
    const all = getProjectGraphSelectorOptions(graphs);
    const names = new Set<string>();
    const duplicates = new Set<string>();
    for (const { label } of all) {
      if (names.has(label)) duplicates.add(label);
      names.add(label);
    }
    return all
      .filter((option) => option.value !== activeId)
      .map((option) =>
        duplicates.has(option.label) ? { ...option, label: `${option.label} (${option.value})` } : option,
      );
  }, [graphs, activeId]);
  const allowCreateGraphs = scope.kind !== 'selected-nodes' && !!scope.allowCreateGraphs;
  const full = scope.kind === 'additional-graphs' && scope.graphIds.length === MAX_ADDITIONAL_GRAPHS;
  const choices: { label: string; value: GraphBuilderEditScope }[] = [];
  if (selection.length)
    choices.push({
      label: `Selected nodes (${selection.length})`,
      value: { kind: 'selected-nodes', nodeIds: selection },
    });
  choices.push({ label: 'Current graph', value: { kind: 'current-graph', allowCreateGraphs } });
  if (options.length)
    choices.push({ label: 'Additional graphs', value: { kind: 'additional-graphs', graphIds: [], allowCreateGraphs } });
  return (
    <fieldset disabled={disabled} css={scopeStyles}>
      <legend>Edit scope</legend>
      <div className="scope-options">
        {choices.map(({ label, value }) => (
          <label key={value.kind}>
            <input
              type="radio"
              name="graph-edit-scope"
              checked={scope.kind === value.kind}
              onChange={() => onChange(value)}
            />
            {label}
          </label>
        ))}
      </div>
      {scope.kind === 'selected-nodes' && <small>Only selected nodes and connections between them can change.</small>}
      {scope.kind === 'additional-graphs' && (
        <>
          <small>Allow edits to the current graph and up to {MAX_ADDITIONAL_GRAPHS} other graphs.</small>
          <Select<GraphSelectorOption, true>
            aria-label="Additional graphs to edit"
            isMulti
            isDisabled={disabled}
            isSearchable
            menuPlacement="auto"
            maxMenuHeight={180}
            options={options}
            placeholder="Choose graphs…"
            value={options.filter((option) => scope.graphIds.includes(option.value))}
            isOptionDisabled={() => scope.graphIds.length >= MAX_ADDITIONAL_GRAPHS}
            onChange={(selected) =>
              onChange({
                ...scope,
                graphIds: selected.map((option) => option.value),
                allowCreateGraphs: allowCreateGraphs && selected.length < MAX_ADDITIONAL_GRAPHS,
              })
            }
          />
        </>
      )}
      {scope.kind !== 'selected-nodes' && (
        <div className="scope-options">
          <label>
            <input
              type="checkbox"
              checked={allowCreateGraphs}
              disabled={full}
              onChange={(event) => onChange({ ...scope, allowCreateGraphs: event.target.checked })}
            />
            Allow creating helper graphs
          </label>
          {full && <small>Deselect an additional graph to make room for helpers.</small>}
        </div>
      )}
    </fieldset>
  );
}

const scopeStyles = css`
  border: 0;
  padding: 0;
  margin: calc(16px * var(--ui-font-scale)) 0;
  min-width: 0;
  legend {
    padding: 0;
    font-weight: 600;
  }
  .scope-options {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 20px;
    margin-top: 8px;
  }
  label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  input {
    accent-color: var(--primary);
    margin: 0;
  }
  small {
    display: block;
    margin: 8px 0;
    color: var(--grey-light);
    font-size: var(--ui-font-size-sm);
  }
`;
