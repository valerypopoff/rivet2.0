import { css } from '@emotion/react';
import { useAtomValue } from 'jotai';
import { useMemo, useState } from 'react';
import {
  evaluationCaseGroups,
  snapshotEvaluationExamples,
  type GraphBuilderCase,
} from '../features/graphBuilder/evaluationCases.js';
import { MAX_EXAMPLES, type GraphBuilderExampleResult } from '../features/graphBuilder/exampleContracts.js';
import type { GraphBuilderExampleCheck } from '../features/graphBuilder/exampleVerification.js';
import type { useAiGraphBuilder } from '../hooks/useAiGraphBuilder.js';
import { evaluationLibraryLoadState, evaluationLibraryState } from '../state/evaluations.js';
import { projectState } from '../state/savedGraphs.js';
import { graphState } from '../state/graph.js';

type CaseSelection = Pick<ReturnType<typeof useAiGraphBuilder>, 'selectedCases' | 'setSelectedCases'>;

const caseStyles = css`
  overflow-wrap: anywhere;
  .case-row {
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 6px 0;
    cursor: pointer;
  }
  .case-row input {
    flex-shrink: 0;
    accent-color: var(--primary);
  }
  .case-result {
    display: grid;
    grid-template-columns: minmax(100px, 1fr) 1fr 1fr;
    gap: 8px;
    padding: 9px 0;
    border-bottom: 1px solid var(--surface-border);
  }
  .case-result .note {
    grid-column: 1 / -1;
  }
  .passed {
    color: var(--success-light);
  }
  .unknown {
    color: var(--warning);
  }
`;

export function GraphBuilderCasePicker({ selectedCases, setSelectedCases }: CaseSelection) {
  const graph = useAtomValue(graphState);
  const project = useAtomValue(projectState);
  const library = useAtomValue(evaluationLibraryState);
  const loading = useAtomValue(evaluationLibraryLoadState);
  const [tooLarge, setTooLarge] = useState(false);
  const groups = useMemo(() => {
    const active = graph.metadata?.id;
    if (!active) return [];
    return evaluationCaseGroups({ ...project, graphs: { ...project.graphs, [active]: graph } }, active, library);
  }, [graph, project, library]);

  function toggle(row: GraphBuilderCase, include: boolean) {
    const next = include ? [...selectedCases, row] : selectedCases.filter((c) => c.key !== row.key);
    if (include && !snapshotEvaluationExamples(next.map((c) => c.example))) {
      setTooLarge(true);
      return;
    }
    setTooLarge(false);
    setSelectedCases(next);
  }

  return (
    <div className="checks scroll" css={caseStyles}>
      <div>
        <strong>
          Behavior checks · {selectedCases.length} of {MAX_EXAMPLES} selected
        </strong>
        Choose saved cases for this workflow, its helpers or related callers. Rivet compares the original and draft
        locally, using only supported built-in nodes. Without cases, only static checks run.
        <div className="note">
          Case data stays local. Rivet can tell the model which case number, port or node failed.
        </div>
        {tooLarge && (
          <div role="alert" className="error">
            This case would exceed the 16 KiB limit. Deselect another case first.
          </div>
        )}
      </div>
      {loading ? (
        <div>
          {loading.failure ? 'Evaluations are unavailable. Reload them in Evaluations.' : 'Loading Evaluations…'}
        </div>
      ) : !groups.length ? (
        <div>
          No saved suites for this workflow. In Evaluations, bind all inputs and add an exact output expectation.
        </div>
      ) : (
        groups.map(({ suite, workflow, cases, notes, protectedOutputs }) => (
          <div key={suite.id}>
            <strong>
              {workflow && workflow + ' · '}
              {suite.name}
            </strong>
            {cases[0] && (
              <div className="note">
                Check {Object.keys(cases[0].example.outputs).join(', ')} against expected values.
                {protectedOutputs.length > 0 && <> Keep {protectedOutputs.join(', ')} equal to the original.</>}
              </div>
            )}
            {notes.map((note) => (
              <div className="note" key={note}>
                {note}
              </div>
            ))}
            {cases.map((row) => {
              const checked = selectedCases.some((c) => c.key === row.key);
              return (
                <label key={row.key} className="case-row">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!checked && selectedCases.length >= MAX_EXAMPLES}
                    onChange={(event) => toggle(row, event.target.checked)}
                  />
                  {row.name}
                </label>
              );
            })}
          </div>
        ))
      )}
    </div>
  );
}

export function behaviorSummary(check?: GraphBuilderExampleCheck) {
  switch (check?.status) {
    case 'passed':
      return `Passed · ${check.count} selected case${check.count === 1 ? '' : 's'}.`;
    case 'failed':
      return 'Failed · At least one selected case failed.';
    case 'unsupported':
      return 'Unverified · Some behavior could not be checked safely.';
    default:
      return 'Not run · No cases selected.';
  }
}

function resultLabel(status: GraphBuilderExampleResult) {
  switch (status) {
    case 'passed':
      return <span className="passed">Passed</span>;
    case 'not-run':
      return 'Not run';
    case 'unsupported-graph':
      return <span className="unknown">Unverified · Unsupported workflow</span>;
    case 'invalid-graph':
      return <span className="error">Failed · Validation</span>;
    case 'boundary-mismatch':
      return <span className="error">Failed · Port mismatch</span>;
    case 'execution-error':
      return <span className="error">Failed · Execution</span>;
    case 'output-mismatch':
      return <span className="error">Failed · Output mismatch</span>;
  }
}

export function GraphBuilderBehaviorChecks({
  check,
  revision,
  selectedCases,
}: {
  check?: GraphBuilderExampleCheck;
  revision: number;
  selectedCases: GraphBuilderCase[];
}) {
  return (
    <div css={caseStyles}>
      <strong>Behavior · Revision {revision}</strong>
      {behaviorSummary(check)}
      {check?.comparisons && (
        <>
          <div className="case-result note">
            <span>Case</span>
            <span>Original</span>
            <span>Draft</span>
          </div>
          {check.comparisons.map(
            ({ original, draft, changedOutputs, protectedUnavailable, originalReason, draftReason }, i) => (
              <div className="case-result" key={i}>
                <span>
                  {i + 1}. {selectedCases[i]?.workflow && selectedCases[i]!.workflow + ' · '}
                  {selectedCases[i]?.suite} · {selectedCases[i]?.name}
                </span>
                {originalReason && original === 'passed' ? 'Partial · Checked outputs passed' : resultLabel(original)}
                {draftReason && draft === 'passed' ? (
                  <span className="unknown">Partial · Checked outputs passed</span>
                ) : protectedUnavailable && draft === 'passed' ? (
                  <span className="unknown">Unverified · Original output unavailable</span>
                ) : (
                  resultLabel(draft)
                )}
                <span className="note">
                  {changedOutputs === undefined
                    ? 'Output comparison unavailable.'
                    : changedOutputs.length
                      ? 'Changed outputs · ' + changedOutputs.join(', ')
                      : originalReason || draftReason
                        ? 'No differences in compared outputs.'
                        : 'Outputs unchanged.'}
                  {originalReason && <div>Original · {originalReason}</div>}
                  {draftReason && <div>Draft · {draftReason}</div>}
                  {protectedUnavailable && ' A protected output could not be compared.'}
                </span>
              </div>
            ),
          )}
          <div className="note">
            These results cover only the selected cases. Other inputs and callers remain unverified.
          </div>
        </>
      )}
    </div>
  );
}
