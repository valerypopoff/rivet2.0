import { getPrimaryKeyboardModifierLabel } from '../utils/keyboardShortcutLabels.js';
import Button from '@atlaskit/button';
import Modal, { ModalBody, ModalFooter, ModalTransition } from '@atlaskit/modal-dialog';
import { css } from '@emotion/react';
import type { GraphId } from '@valerypopoff/rivet2-core';
import { useAtomValue } from 'jotai';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { GRAPH_BUILDER_LIMITS, type GraphDiagnostic } from '../domain/graphBuilder/index.js';
import { isImpactDiagnostic } from '../features/graphBuilder/impactReview.js';
import { currentGraphOverview, type ReviewChange } from '../features/graphBuilder/graphReview.js';
import {
  isGraphBuilderTerminalViewState,
  type GraphBuilderPreview,
} from '../features/graphBuilder/sessionController.js';
import { useIOProvider } from '../providers/ProvidersContext.js';
import { wrapAsync } from '../utils/errorHandling.js';
import type { useAiGraphBuilder } from '../hooks/useAiGraphBuilder.js';
import { graphState } from '../state/graph.js';
import { AiAssistPromptInput } from './AiAssistPromptModal.js';
import { AppModalHeader } from './AppModalHeader.js';
import { GraphBuilderCasePicker, GraphBuilderBehaviorChecks, behaviorSummary } from './GraphBuilderBehaviorChecks.js';
import { GraphBuilderModelPicker } from './GraphBuilderModelPicker.js';
import { GraphBuilderReviewCanvas } from './GraphBuilderReviewCanvas.js';
import { GraphBuilderDiagnostics, terminalHeading, terminalMessage } from './GraphBuilderSessionDetails.js';

const ComparisonEditor = lazy(() => import('./ProjectComparisonDiffEditor.js'));
type Session = ReturnType<typeof useAiGraphBuilder>;
type WorkspaceProps = {
  session: Session;
  model: string;
  missingConfiguration?: string;
  onClose: () => void;
  onCancel: () => void;
  onSend: () => void;
  canStart: boolean;
  prompt: string;
  setPrompt: (text: string) => void;
  reply: string;
  setReply: (text: string) => void;
  children: ReactNode;
  footer: ReactNode;
};

const styles = css`
  display: grid;
  grid-template-columns: minmax(300px, 34%) minmax(0, 1fr);
  box-sizing: border-box;
  height: 100%;
  min-height: 340px;
  gap: 20px;
  padding: 2px 0;
  .conversation,
  .review {
    display: flex;
    min-height: 0;
    min-width: 0;
    flex-direction: column;
  }
  .conversation {
    gap: 12px;
  }
  .conversation-heading,
  .review-toolbar,
  .change-controls,
  .inline-actions,
  .graph-legend {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .conversation-heading {
    justify-content: space-between;
    min-height: 36px;
  }
  .conversation-heading strong {
    font-size: 1.1em;
  }
  .model,
  .note,
  .graph-legend,
  .review-status,
  .change-controls {
    color: var(--grey-light);
    font-size: var(--ui-font-size-sm);
  }
  .model,
  .review-name {
    white-space: nowrap;
    text-overflow: ellipsis;
    overflow: hidden;
  }
  .model {
    max-width: 60%;
  }
  .scroll {
    overflow: auto;
    overscroll-behavior: contain;
    min-height: 0;
    scrollbar-gutter: stable;
  }
  .history {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .history > div {
    padding: 12px 14px;
    border-radius: 9px;
    background: var(--grey-darker);
    overflow-wrap: anywhere;
    white-space: pre-wrap;
    line-height: 1.45;
  }
  .history .user {
    background: var(--grey-dark);
    margin-left: 18px;
  }
  .history .assistant {
    margin-right: 18px;
  }
  .history strong {
    display: block;
    margin-bottom: 5px;
    font-size: var(--ui-font-size-sm);
  }
  .assistant strong {
    color: var(--primary);
  }
  .composer {
    display: grid;
    min-width: 0;
    gap: 10px;
  }
  .composer textarea {
    max-height: 26vh;
    min-width: 0;
    box-sizing: border-box;
  }
  .inline-actions {
    justify-content: space-between;
  }
  .setup {
    max-height: 40%;
    flex-shrink: 0;
  }
  .setup summary {
    font-weight: 600;
    cursor: pointer;
  }
  .review {
    border: 1px solid var(--surface-border);
    border-radius: 10px;
    overflow: hidden;
    background: var(--grey-darker-darker);
  }
  .review-toolbar {
    padding: 0 12px;
    border-bottom: 1px solid var(--surface-border);
    min-height: 48px;
    flex-shrink: 0;
    gap: 6px;
  }
  .review-toolbar select {
    font-size: var(--ui-font-size-sm);
    margin-block: 4px;
    max-width: 100%;
  }
  .review-toolbar button {
    padding: 14px 10px 12px;
    background: none;
    color: var(--grey-light);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
    border: 0;
    border-bottom: 2px solid transparent;
  }
  .review-toolbar button[aria-pressed='true'] {
    border-color: var(--primary);
    color: var(--foreground);
  }
  .review-toolbar button:hover {
    color: var(--foreground);
  }
  .review-name {
    margin-left: auto;
    font-size: var(--ui-font-size-sm);
    max-width: 43%;
  }
  .review select {
    background: var(--grey-dark);
    border: 1px solid var(--surface-border);
    border-radius: 6px;
    color: var(--foreground);
    min-width: 0;
    padding: 7px;
  }
  .graph-legend {
    padding: 10px 14px;
    border-top: 1px solid var(--surface-border);
    gap: 14px;
  }
  .review-empty {
    padding: 28px;
    text-align: center;
    margin: auto;
    color: var(--grey-light);
  }
  .changes,
  .checks {
    padding: 16px;
  }
  .change-controls {
    flex-wrap: nowrap;
    margin-bottom: 14px;
  }
  .change-controls select {
    flex: 1;
  }
  .sides {
    display: grid;
    grid-template-columns: 1fr 1fr;
    font-weight: 600;
    text-align: center;
    border-bottom: 1px solid var(--surface-border);
    padding: 8px 0;
    margin-bottom: 8px;
  }
  .review-status {
    padding: 12px 16px;
    border-top: 1px solid var(--surface-border);
  }
  .checks > div {
    padding: 14px 0;
    line-height: 1.5;
    border-bottom: 1px solid var(--surface-border);
  }
  .checks > div:first-child {
    padding-top: 0;
  }
  .checks strong {
    display: block;
    margin-bottom: 5px;
  }
  .checks ul {
    padding-left: 20px;
    overflow-wrap: anywhere;
  }
  .checks li {
    margin-top: 6px;
  }
  .graph-builder-session-diagnostic-error,
  .error {
    color: var(--error-light);
  }
  .graph-builder-session-diagnostic-warning {
    color: var(--warning);
  }
  @media (max-width: 850px) {
    grid-template-columns: minmax(0, 1fr);
    height: auto;
    .conversation {
      max-height: 60vh;
    }
    .review {
      height: 54vh;
      min-height: 320px;
    }
    .review-name {
      max-width: 100%;
    }
  }
`;

export function GraphBuilderWorkspace({
  session,
  model,
  missingConfiguration,
  onClose,
  onCancel,
  onSend,
  canStart,
  prompt,
  setPrompt,
  reply,
  setReply,
  children,
  footer,
}: WorkspaceProps) {
  const { state, conversation } = session;
  const terminal = state && isGraphBuilderTerminalViewState(state) ? state : undefined;
  const preview = state && 'preview' in state ? state.preview : terminal?.retainedPreview;
  const ready = state?.status === 'ready-for-preview';
  const [acknowledged, setAcknowledged] = useState<GraphBuilderPreview>();
  const needsApproval = preview?.examples?.status === 'unsupported';
  const approval =
    needsApproval && acknowledged === preview ? { acceptUnverifiedRevision: preview.draftRevision } : undefined;
  const answering = state?.status === 'awaiting-user';
  const working = state && 'progress' in state;
  const history = useRef<HTMLDivElement>(null);
  const text = state ? reply : prompt;
  const oversized = text.trim().length > GRAPH_BUILDER_LIMITS.maxStringLength;
  const sendDisabled = (!state && !canStart) || oversized || !text.trim();
  useEffect(() => {
    const list = history.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [conversation, state?.status]);
  const composer = (
    <div className="composer">
      <AiAssistPromptInput
        prompt={text}
        onPromptChange={state ? setReply : setPrompt}
        minimumRows={state ? 3 : 6}
        placeholder={
          ready ? 'Request changes…' : answering ? 'Answer Rivet…' : 'Describe the graph to create or edit...'
        }
        onGenerate={onSend}
        generateDisabled={sendDisabled}
      />
      {oversized && (
        <span role="alert" className="error">
          Use at most {GRAPH_BUILDER_LIMITS.maxStringLength} characters.
        </span>
      )}
      {!state && (
        <>
          <GraphBuilderModelPicker />
          {children}
          {missingConfiguration && (
            <div role="alert" className="error">
              {missingConfiguration}
            </div>
          )}
        </>
      )}
      <div className="inline-actions">
        <span className="note">{getPrimaryKeyboardModifierLabel()} + Enter to send</span>
        <Button appearance={ready ? 'default' : 'primary'} isDisabled={sendDisabled} onClick={onSend}>
          {ready ? 'Request changes' : answering ? 'Send answer' : 'Generate'}
        </Button>
      </div>
    </div>
  );
  return (
    <ModalTransition>
      <Modal
        testId="graph-builder-workspace"
        width="min(1420px, 96vw)"
        height="min(940px, calc(100vh - 48px))"
        autoFocus={false}
        onClose={onClose}
      >
        <AppModalHeader title="Generate graph using AI" onClose={onClose} />
        <ModalBody>
          <div css={styles} data-rivet-consume-run-hotkey="true">
            <section className="conversation" aria-label="Conversation">
              <div className="conversation-heading">
                <strong>Conversation</strong>
                {state && (
                  <span className="model" title={model}>
                    {model}
                  </span>
                )}
              </div>
              {!state ? (
                <div className="scroll">{composer}</div>
              ) : (
                <>
                  <div className="history scroll" ref={history} role="log" aria-label="Graph Builder messages">
                    {(conversation ?? [{ role: 'user', text: prompt }]).map((entry, index) => (
                      <div className={entry.role} key={index}>
                        <strong>
                          {entry.role === 'user' ? 'You' : 'Rivet'}
                          {entry.draftRevision !== undefined && ' · Revision ' + entry.draftRevision}
                        </strong>
                        {entry.text}
                      </div>
                    ))}
                    {ready && state.refinementIssue && (
                      <div role="status" className="assistant">
                        <strong>Previous preview restored</strong>
                        {state.refinementIssue}
                      </div>
                    )}
                    {working && (
                      <div role="status" className="assistant">
                        <strong>Rivet</strong>
                        {state.progress}
                      </div>
                    )}
                    {terminal && (
                      <div>
                        <strong>{terminalHeading(terminal.status)}</strong>
                        {terminalMessage(terminal.result)}
                      </div>
                    )}
                  </div>
                  <details className="setup scroll">
                    <summary>Edit scope</summary>
                    {children}
                  </details>
                  {(answering || (ready && preview?.canRefine)) && composer}
                  {ready && !preview?.canRefine && (
                    <span className="note">
                      Too little session budget remains for another edit. Apply or discard this draft.
                    </span>
                  )}
                </>
              )}
            </section>
            <Review key={preview?.previewId ?? 'current'} preview={preview} session={session} />
          </div>
        </ModalBody>
        <ModalFooter>
          {footer}
          {answering && state.refining && <Button onClick={onCancel}>Cancel refinement</Button>}
          {working && (
            <Button aria-label="Cancel generation" onClick={onCancel}>
              Cancel
            </Button>
          )}
          {ready && preview?.lastEdit && (
            <Button isDisabled={!!reply.trim()} onClick={wrapAsync(session.undoLastEdit, 'Undo last AI edit')}>
              Undo last AI edit
            </Button>
          )}
          {ready && needsApproval && (
            <label
              css={css`
                display: flex;
                align-items: center;
                gap: 6px;
                color: var(--warning);
                cursor: pointer;
                input {
                  accent-color: var(--primary);
                }
              `}
            >
              <input
                type="checkbox"
                checked={acknowledged === preview}
                onChange={(event) => setAcknowledged(event.target.checked ? preview : undefined)}
              />
              I accept revision {preview.draftRevision}{' '}
              {preview.unresolvedExampleRevision !== undefined
                ? `without retesting the failure on revision ${preview.unresolvedExampleRevision}.`
                : 'without verifying all selected cases.'}
            </label>
          )}
          {(ready || state?.status === 'committing') && (
            <Button
              appearance="primary"
              isDisabled={!ready || !!reply.trim() || (needsApproval && !approval)}
              onClick={wrapAsync(() => session.apply(approval), 'Apply Graph Builder draft')}
            >
              {ready ? 'Apply' : 'Applying…'}
            </Button>
          )}
          {terminal && (
            <Button appearance="primary" onClick={onClose}>
              Close
            </Button>
          )}
        </ModalFooter>
      </Modal>
    </ModalTransition>
  );
}

function Review({ preview, session }: { preview?: GraphBuilderPreview; session: Session }) {
  const current = useAtomValue(graphState);
  const { state, getReviewGraph } = session;
  const [lastEdit, setLastEdit] = useState(false);
  const changes = (lastEdit ? preview?.lastEdit?.graphs : preview?.delta.graphDeltas) ?? [];
  const ids = changes.map((d) => d.graphId as GraphId);
  const [selectedId, setGraphId] = useState<GraphId>();
  const graphId =
    selectedId && ids.includes(selectedId) ? selectedId : ids.find((id) => id === current.metadata?.id) ?? ids[0];
  const [tab, setTab] = useState('Graph');
  const [change, setChange] = useState(0);
  const graph = useMemo(
    () =>
      preview && graphId ? getReviewGraph?.(graphId, preview.draftRevision, lastEdit) : currentGraphOverview(current),
    [preview, graphId, current, getReviewGraph, lastEdit],
  );
  const title = (id: GraphId) => {
    const change = changes.find((item) => item.graphId === id);
    const name = change?.graphName || (id === current.metadata?.id ? current.metadata?.name : undefined) || id;
    if (ids.length === 1) return name;
    const ambiguous = changes.some((item) => item.graphId !== id && item.graphName === name);
    return (
      name +
      (ambiguous ? ' (' + id + ')' : '') +
      (change?.graphChange === 'created' ? ' · New' : change?.graphChange === 'removed' ? ' · Removed' : ' · Modified')
    );
  };
  const behavior = preview
    ? { revision: preview.draftRevision, check: preview.examples }
    : state && 'result' in state
      ? state.behavior
      : undefined;
  const diagnostics =
    state && 'result' in state && 'diagnostics' in state.result ? state.result.diagnostics : preview?.diagnostics ?? [];
  return (
    <section className="review" aria-label="Graph review">
      <div className="review-toolbar">
        {['Graph', 'Changes', 'Checks'].map((name) => (
          <button type="button" key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
            {name}
          </button>
        ))}
        {tab !== 'Checks' && preview?.lastEdit && (
          <select
            aria-label="Compare changes"
            value={lastEdit ? 'last' : 'all'}
            onChange={(event) => {
              setLastEdit(event.target.value === 'last');
              setChange(0);
            }}
          >
            <option value="all">All changes</option>
            <option value="last">Last AI edit</option>
          </select>
        )}
        {tab !== 'Checks' &&
          (graphId && ids.length > 1 ? (
            <select
              className="review-name"
              aria-label="Review graph"
              value={graphId}
              onChange={(event) => {
                setGraphId(event.target.value as GraphId);
                setChange(0);
              }}
            >
              {ids.map((id) => (
                <option value={id} key={id}>
                  {title(id)}
                </option>
              ))}
            </select>
          ) : (
            <span className="review-name">{graphId ? title(graphId) : current.metadata?.name || 'Current graph'}</span>
          ))}
      </div>
      {tab === 'Checks' ? (
        !state ? (
          <GraphBuilderCasePicker selectedCases={session.selectedCases} setSelectedCases={session.setSelectedCases} />
        ) : (
          <Checks issues={diagnostics} preview={preview}>
            {behavior ? (
              <GraphBuilderBehaviorChecks {...behavior} selectedCases={session.selectedCases} />
            ) : (
              <div>
                <strong>Behavior</strong>
                {session.selectedCases.length && !('result' in state)
                  ? `${session.selectedCases.length} selected. Waiting for a valid draft.`
                  : 'Not run · No draft results available.'}
              </div>
            )}
            {session.trace && <SessionTrace trace={session.trace} />}
          </Checks>
        )
      ) : !graph ? (
        <div className="review-empty">This draft revision is no longer available.</div>
      ) : tab === 'Graph' ? (
        <>
          <GraphBuilderReviewCanvas
            key={String(lastEdit) + graphId}
            graph={graph}
            openChange={(index) => {
              setChange(index);
              setTab('Changes');
            }}
          />
          {preview && (
            <div className="graph-legend">
              <span style={{ color: 'var(--success-light)' }}>+ Added</span>
              <span style={{ color: 'var(--warning)' }}>Changed</span>
              <span style={{ color: 'var(--error-light)' }}>− Removed</span>
              <span>Select a highlighted node or wire to inspect it.</span>
            </div>
          )}
        </>
      ) : (
        <Changes
          changes={graph.changes}
          index={change}
          select={setChange}
          fromRevision={lastEdit ? preview?.lastEdit?.fromRevision : undefined}
        />
      )}
      {tab !== 'Checks' && (
        <div className="review-status">
          {preview ? (
            <>
              {lastEdit ? (
                preview.lastEdit?.notice && <div>{preview.lastEdit.notice}</div>
              ) : (
                <div>{preview.summary}</div>
              )}
              Private draft · Revision {preview.draftRevision} · {behaviorSummary(preview.examples)}{' '}
              {preview.unresolvedExampleRevision !== undefined && (
                <strong style={{ color: 'var(--warning)' }}>
                  An earlier check failed. See Checks before applying.{' '}
                </strong>
              )}
              {diagnostics.some((issue) => isImpactDiagnostic(issue) && issue.severity === 'warning') ? (
                <strong style={{ color: 'var(--warning)' }}>Review the impact in Checks.</strong>
              ) : (
                diagnostics.length > 0 && 'See Checks for details.'
              )}
              {graph?.changes.some((change) => change.removesProtectedSettings) && (
                <strong style={{ color: 'var(--warning)' }}> This edit removes a node with protected settings.</strong>
              )}
            </>
          ) : behavior ? (
            <>
              {state?.status === 'committed' && 'Applied to the editor. '}
              {behaviorSummary(behavior.check)} See Checks for details.
            </>
          ) : diagnostics.length ? (
            'See Checks for details.'
          ) : state?.status === 'committed' ? (
            'Applied to the editor.'
          ) : !state ? (
            session.selectedCases.length ? (
              `Selected for local checks · ${session.selectedCases.length}`
            ) : (
              'Choose optional Evaluation cases in Checks. Your project stays unchanged until you click Apply.'
            )
          ) : (
            'Current graph. Your project stays unchanged until you click Apply.'
          )}
        </div>
      )}
    </section>
  );
}

function Changes({
  changes,
  index,
  select,
  fromRevision,
}: {
  fromRevision?: number;
  changes: ReviewChange[];
  index: number;
  select: (index: number) => void;
}) {
  const item = changes[index];
  if (!item) return <div className="review-empty">No draft changes to review yet.</div>;
  return (
    <div className="changes scroll">
      <div className="change-controls">
        <select aria-label="Change to inspect" value={index} onChange={(e) => select(Number(e.target.value))}>
          {changes.map(({ label, kind, removesProtectedSettings, fields }, i) => (
            <option key={i} value={i}>
              {kind} · {removesProtectedSettings && 'Removes protected settings · '}
              {label}
              {!!fields?.length && ' · ' + fields.slice(0, 3).join(', ') + (fields.length > 3 ? '…' : '')}
            </option>
          ))}
        </select>
        <span>
          {index + 1} of {changes.length}
        </span>
        <Button aria-label="Previous change" isDisabled={index === 0} onClick={() => select(index - 1)}>
          ‹
        </Button>
        <Button aria-label="Next change" isDisabled={index === changes.length - 1} onClick={() => select(index + 1)}>
          ›
        </Button>
      </div>
      <div className="sides">
        <span>{fromRevision === undefined ? 'Before' : 'Revision ' + fromRevision}</span>
        <span>Draft</span>
      </div>
      <Suspense fallback={<div>Loading comparison…</div>}>
        <ComparisonEditor previousText={item.before} currentText={item.after} wrapLines />
      </Suspense>
    </div>
  );
}

function SessionTrace({ trace }: { trace: NonNullable<Session['trace']> }) {
  const io = useIOProvider();
  const estimated = trace.usage.costUsd;
  const complete = trace.attempts.every((t) => t.usage.costUsd !== undefined);
  return (
    <details>
      <summary>
        Session trace · {trace.attempts.length} {trace.attempts.length === 1 ? 'attempt' : 'attempts'} ·{' '}
        {estimated === undefined
          ? 'Cost unavailable'
          : '$' + estimated.toFixed(4) + (complete ? ' estimated' : ' estimated, some costs unknown')}
      </summary>
      <ol>
        {trace.attempts.map(({ phase, decision, reads, edit, validation, behavior, durationMs, error, issues }, i) => (
          <li key={i}>
            {[
              phase,
              decision,
              reads?.map((r) => [r.type, r.status].filter(Boolean).join(' · ')).join(', '),
              edit,
              validation && 'Validation ' + validation,
              behavior && 'Behavior ' + behavior,
              error,
              ...issues,
              durationMs !== undefined && durationMs + ' ms',
            ]
              .filter(Boolean)
              .join(' · ')}
          </li>
        ))}
      </ol>
      <Button
        onClick={wrapAsync(
          () => io.saveString(JSON.stringify(trace, null, 2), 'graph-builder-trace.json'),
          'Export Graph Builder trace',
        )}
      >
        Export trace
      </Button>
    </details>
  );
}

function Checks({
  issues,
  preview,
  children,
}: {
  issues: readonly GraphDiagnostic[];
  preview?: GraphBuilderPreview;
  children: ReactNode;
}) {
  const impact = issues.filter(isImpactDiagnostic);
  const diagnostics = issues.filter((issue) => !isImpactDiagnostic(issue));
  return (
    <div className="checks scroll">
      {children}
      {preview && (
        <>
          <div>
            <strong>Structure · All changes</strong>Checked nodes, connections, ports and graph boundaries in every
            changed graph.
          </div>
          <div>
            <strong>Static checks</strong>Checked applicable syntax, settings, required inputs and output wiring. No new
            errors found.
          </div>
        </>
      )}
      {impact.length > 0 && (
        <div>
          <strong>Impact</strong>
          These are possible effects inferred from graph structure. Only the selected cases above test behavior.
          <GraphBuilderDiagnostics diagnostics={impact} preview={preview} />
        </div>
      )}
      {diagnostics.length > 0 && (
        <div>
          <strong>Diagnostics</strong>
          {!preview && 'No verified preview is available.'}
          <GraphBuilderDiagnostics diagnostics={diagnostics} preview={preview} />
        </div>
      )}
    </div>
  );
}
