import Button from '@atlaskit/button';
import { PortalSelect as Select } from './PortalSelect.js';
import { css } from '@emotion/react';
import { atom, useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useEffect, useMemo, useState, type FC } from 'react';
import {
  isGraphBuilderTerminalViewState,
  type GraphBuilderSessionViewState,
} from '../features/graphBuilder/sessionController.js';
import { MAX_ADDITIONAL_GRAPHS, type GraphBuilderEditScope } from '../features/graphBuilder/editScope.js';
import { useAiGraphBuilder } from '../hooks/useAiGraphBuilder.js';
import { useCenterViewOnGraph } from '../hooks/useCenterViewOnGraph.js';
import { evaluationLibraryState } from '../state/evaluations.js';
import { graphState } from '../state/graph.js';
import { selectedNodesState } from '../state/graphBuilder.js';
import { projectState } from '../state/savedGraphs.js';
import { getProjectGraphSelectorOptions, type GraphSelectorOption } from '../utils/graphSelectorOptions.js';
import { graphBuilderModelSelectionState, graphBuilderModelState } from '../state/graphBuilderAi.js';
import { wrapAsync } from '../utils/errorHandling.js';
import { GraphBuilderWorkspace } from './GraphBuilderWorkspace.js';

export const showAiGraphCreatorInputState = atom(false);

export const AiGraphCreatorInput: FC = () => {
  const [prompt, setPrompt] = useState('');
  const [reply, setReply] = useState('');
  const [show, setShow] = useAtom(showAiGraphCreatorInputState);

  const { assistModel } = useAtomValue(graphBuilderModelState);
  const setModelSelection = useSetAtom(graphBuilderModelSelectionState);
  const activeGraph = useAtomValue(graphState);
  const selectedNodes = useAtomValue(selectedNodesState);
  const [requestedScope, setRequestedScope] = useState<GraphBuilderEditScope>();
  const editScope: GraphBuilderEditScope =
    requestedScope ??
    (selectedNodes.length ? { kind: 'selected-nodes', nodeIds: selectedNodes } : { kind: 'current-graph' });
  const needsGraphs = editScope.kind === 'additional-graphs' && !editScope.graphIds.length;
  const centerViewOnGraph = useCenterViewOnGraph();

  const session = useAiGraphBuilder();
  const { state, reset, setSelectedCases } = session;
  const library = useAtomValue(evaluationLibraryState);

  // Re-select if the source changes during setup. Running sessions keep their snapshot.
  useEffect(() => {
    if (!state) setSelectedCases((rows) => (rows.length ? [] : rows));
  }, [activeGraph, library, state, setSelectedCases]);
  const canStart = !assistModel.missingConfiguration && !needsGraphs;

  // An unfinished clarification answer must not become a new edit or block Apply.
  useEffect(() => {
    setReply('');
  }, [state?.status]);

  useEffect(() => {
    if (show) return;
    void reset();
    setModelSelection(undefined);
    setRequestedScope(undefined);
  }, [reset, setModelSelection, show]);

  const send = wrapAsync(async () => {
    if (!state) {
      if (!canStart || !prompt.trim()) return;
      setRequestedScope(editScope);
      await session.start(prompt, editScope);
      return;
    }

    const answer = reply.trim();
    if (!answer) return;
    setReply('');
    if (state.status === 'awaiting-user') await session.resume(answer);
    else if (state.status === 'ready-for-preview') await session.refine(answer);
  }, 'Send Graph Builder message');

  const closeModal = () => {
    if (state?.status === 'committing') return;
    if (
      state &&
      !isGraphBuilderTerminalViewState(state) &&
      !window.confirm('Discard the private Graph Builder draft and close?')
    )
      return;
    setShow(false);
  };

  const startOver = wrapAsync(async () => {
    if (state?.status === 'ready-for-preview' && !window.confirm('Discard this private draft and start over?')) return;
    await reset();
    setRequestedScope(undefined);
  }, 'Start Graph Builder over');

  if (!show) return null;
  return (
    <GraphBuilderWorkspace
      session={session}
      model={session.capturedModelDisplayName ?? assistModel.displayName}
      missingConfiguration={assistModel.missingConfiguration}
      onClose={closeModal}
      onCancel={wrapAsync(session.cancel, 'Cancel Graph Builder')}
      onSend={send}
      canStart={canStart}
      prompt={prompt}
      setPrompt={setPrompt}
      reply={reply}
      setReply={setReply}
      footer={
        state && (
          <GraphBuilderFooterActions
            onDiscard={wrapAsync(session.discard, 'Discard Graph Builder draft')}
            onStartOver={startOver}
            onViewGraph={() => {
              centerViewOnGraph(activeGraph);
              closeModal();
            }}
            state={state}
          />
        )
      }
    >
      <GraphBuilderScopePicker scope={editScope} disabled={!!state} onChange={setRequestedScope} />
    </GraphBuilderWorkspace>
  );
};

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
  const contextOptions = options.filter(
    (graph) => scope.kind !== 'additional-graphs' || !scope.graphIds.includes(graph.value),
  );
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
              onChange={() => onChange({ ...value, readGraphIds: scope.readGraphIds })}
            />
            {label}
          </label>
        ))}
      </div>
      {scope.kind === 'selected-nodes' && (
        <>
          <div className="scope-options">
            <label>
              <input
                type="checkbox"
                checked={!!scope.allowRestructuring}
                onChange={(event) => onChange({ ...scope, allowRestructuring: event.target.checked })}
              />
              Allow restructuring within selection
            </label>
          </div>
          <small>
            {scope.allowRestructuring
              ? 'Add, remove or replace nodes inside the selection. Connections to outside ports must be preserved.'
              : 'Only selected nodes and connections between them can change.'}
          </small>
        </>
      )}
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
                readGraphIds: scope.readGraphIds?.filter((id) => !selected.some((option) => option.value === id)),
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
      <div className="scope-options">
        <label>
          <input
            type="checkbox"
            checked={!!scope.allowRepositioning}
            onChange={(event) => onChange({ ...scope, allowRepositioning: event.target.checked })}
          />
          Allow moving existing nodes
        </label>
      </div>
      <small>
        The model can see the entire current graph, including unselected nodes
        {scope.kind === 'additional-graphs' ? ', and graphs selected for editing' : ''}.
        {options.length > 0 && ' Other graphs share names and ports only unless you grant read access.'}
      </small>
      {contextOptions.length > 0 && (
        <>
          <div className="context-label">Read-only context (optional)</div>
          <Select<GraphSelectorOption, true>
            aria-label="Graphs to read without editing"
            isMulti
            isDisabled={disabled}
            isSearchable
            menuPlacement="auto"
            maxMenuHeight={180}
            options={contextOptions}
            placeholder="Choose graphs to read…"
            value={contextOptions.filter((graph) => scope.readGraphIds?.includes(graph.value))}
            onChange={(selected) => onChange({ ...scope, readGraphIds: selected.map((graph) => graph.value) })}
          />
        </>
      )}
    </fieldset>
  );
}

const scopeStyles = css`
  border: 0;
  padding: 0;
  margin: 6px 0;
  min-width: 0;
  legend {
    padding: 0;
    font-weight: 600;
  }
  .context-label {
    margin: 12px 0 5px;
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
