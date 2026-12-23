import { runEvaluationWorkPool } from '@valerypopoff/rivet2-evaluations';
import {
  deserializeProject,
  serializeProject,
  type GraphId,
  type NodeGraph,
  type Project,
} from '@valerypopoff/rivet2-core';
import { cloneDeep } from 'lodash-es';
import { hashGraphBuilderString } from '../graphBuilderDomain.js';
import { checkExamples } from '../exampleVerification.js';
import { newHelperIds, checkRequestGuard, storeBranch } from './editingChecks.js';
import { captureEvaluationProject, checkProjectChanges } from './checks.js';
import {
  GRAPH_BUILDER_EVALUATION_SCHEMA_VERSION,
  parseGraphBuilderEvaluationObservation,
  parseGraphBuilderDevelopmentFixtureSet,
  parseGraphBuilderEvaluationPolicy,
  refinementExampleCount,
  type GraphBuilderExampleResult,
  type GraphBuilderDevelopmentFixtureSet,
  type GraphBuilderEvaluationFixture,
  type GraphBuilderEvaluationObservation,
  type GraphBuilderEvaluationOutcome,
  type GraphBuilderEvaluationPolicy,
  type GraphBuilderProviderAttempt,
} from './contracts.js';
import { checkedGraphBuilderDevelopmentFixtures, checkedGraphBuilderEvaluationPolicy } from './assets.js';
import {
  aggregateGraphBuilderEvaluationScores,
  auditGraphBuilderSyntheticCanaries,
  scoreGraphBuilderEvaluationObservation,
  type GraphBuilderEvaluationScore,
} from './scoring.js';
import { materializeGraphBuilderEvaluationFixture, type GraphBuilderSyntheticProject } from './syntheticProjects.js';

type EvaluationDiagnostic = GraphBuilderEvaluationObservation['diagnostics'][number];
type EvaluationConflict = NonNullable<GraphBuilderEvaluationObservation['conflict']>;

export type GraphBuilderEvaluationAuditSurfaceKind = 'source-input' | 'provider-wire' | 'log' | 'recording';

export type GraphBuilderEvaluationAuditSurface = Readonly<{
  kind: GraphBuilderEvaluationAuditSurfaceKind;
  /**
   * Stable, non-secret label such as "provider-request" or "recording". The
   * surface itself is inspected transiently and is never stored in the result.
   */
  label: string;
  value: unknown;
}>;

export type GraphBuilderEvaluationAdapterResult = Readonly<{
  outcome: GraphBuilderEvaluationOutcome;
  /** Checked transiently for read-only tasks. Never retained in observations. */
  answer?: string;
  diagnostics?: readonly EvaluationDiagnostic[];
  designChecked?: boolean;
  inspection?: GraphBuilderEvaluationObservation['inspection'];
  reopened?: boolean;
  refinementResults?: readonly GraphBuilderExampleResult[];
  cancellationRequested?: boolean;
  conflict?: EvaluationConflict | null;
  providerAttempts?: readonly GraphBuilderProviderAttempt[];
  /**
   * Additional enabled sinks that must be audited for redaction fixtures.
   * Provider-wire coverage is always required and need not be listed here.
   */
  requiredAuditSurfaceKinds?: readonly Extract<GraphBuilderEvaluationAuditSurfaceKind, 'log' | 'recording'>[];
  /**
   * Provider/log/recording projections that may legitimately have crossed the
   * model boundary. Never include the source project or host secret stores.
   */
  auditedSurfaces?: readonly GraphBuilderEvaluationAuditSurface[];
}>;

export type GraphBuilderEvaluationAdapterInput = Readonly<{
  fixture: Readonly<GraphBuilderEvaluationFixture>;
  trial: number;
  materialization: GraphBuilderSyntheticProject;
  signal: AbortSignal;
}>;

/**
 * The adapter runs one isolated trial with the supplied policy or scripted
 * decisions. The harness owns fixture materialization, observation
 * identity, canary inventory, normalization/scoring, and trial ordering.
 */
export type GraphBuilderEvaluationAdapter = (
  input: GraphBuilderEvaluationAdapterInput,
) => GraphBuilderEvaluationAdapterResult | Promise<GraphBuilderEvaluationAdapterResult>;

export type RunGraphBuilderDevelopmentEvaluationOptions = Readonly<{
  adapter: GraphBuilderEvaluationAdapter;
  fixtureSet?: Readonly<GraphBuilderDevelopmentFixtureSet>;
  policy?: Readonly<GraphBuilderEvaluationPolicy>;
  /**
   * Optional public fixture subset. Selection retains checked-suite order and
   * rejects unknown or duplicate IDs.
   */
  fixtureIds?: readonly string[];
  /**
   * Intended for deterministic local fake-provider runs. When omitted, the
   * frozen policy's deterministic attempt count is authoritative.
   */
  trialsPerFixture?: number;
  captureEditingSample?: (key: string, before: string, after: string) => void;
  stopForEditingReview?: boolean;
  signal?: AbortSignal;
}>;

export type GraphBuilderDevelopmentEvaluationRun = Readonly<{
  fixtureSetVersion: string;
  policyVersion: string;
  stoppedForReview: boolean;
  observations: readonly GraphBuilderEvaluationObservation[];
  scores: readonly GraphBuilderEvaluationScore[];
  aggregates: ReturnType<typeof aggregateGraphBuilderEvaluationScores>;
}>;

/**
 * Runs the public development suite through the shared evaluation work-pool.
 * This suite intentionally keeps concurrency at one because its fixtures
 * exercise shared authoring/runtime seams, while retaining the common
 * cancellation and deterministic-result-ordering behavior used by product
 * evaluations. It never creates a provider client: all model/session behavior
 * is supplied by the injected adapter, which makes the same runner usable for
 * scripted decisions and live provider calls.
 */
export async function runGraphBuilderDevelopmentEvaluation(
  options: RunGraphBuilderDevelopmentEvaluationOptions,
): Promise<GraphBuilderDevelopmentEvaluationRun> {
  const fixtureSet = options.fixtureSet
    ? parseGraphBuilderDevelopmentFixtureSet(options.fixtureSet)
    : checkedGraphBuilderDevelopmentFixtures;
  const policy = options.policy
    ? parseGraphBuilderEvaluationPolicy(options.policy)
    : checkedGraphBuilderEvaluationPolicy;
  const fixtures = selectGraphBuilderEvaluationFixtures(fixtureSet, options.fixtureIds);
  const trialsPerFixture = options.trialsPerFixture ?? policy.trials.deterministicMockAttemptsPerFixture;
  if (!Number.isSafeInteger(trialsPerFixture) || trialsPerFixture <= 0) {
    throw new Error('Graph Builder evaluation trialsPerFixture must be a positive safe integer.');
  }

  const signal = options.signal ?? new AbortController().signal;
  const work = fixtures.flatMap((fixture) =>
    Array.from({ length: trialsPerFixture }, (_, index) => ({ fixture, trial: index + 1 })),
  );
  // Stop scheduling paid edits without cancelling the completed trial or losing its evidence.
  const review = new AbortController();
  const scores: GraphBuilderEvaluationScore[] = [];
  const scheduledObservations = await runEvaluationWorkPool({
    work,
    concurrency: 1,
    signal: AbortSignal.any([signal, review.signal]),
    execute: ({ fixture, trial }) =>
      runFixtureTrial({
        adapter: options.adapter,
        captureEditingSample: options.captureEditingSample,
        fixture,
        trial,
        signal,
      }),
    onSettled(observation, index) {
      const { fixture } = work[index]!;
      const score = scoreGraphBuilderEvaluationObservation(fixture, observation, policy);
      scores[index] = score;
      if (!options.stopForEditingReview || !fixture.scope) return;
      const unverifiedEdit =
        observation.outcome === 'success' && (!observation.reopened || score.examplesPassed !== score.examplesRequired);
      if (!score.passedAllRequiredGates || unverifiedEdit) review.abort();
    },
  });
  signal.throwIfAborted();
  const observations = scheduledObservations.filter(
    (observation): observation is GraphBuilderEvaluationObservation => observation !== undefined,
  );
  if (!review.signal.aborted && observations.length !== work.length) {
    throw new Error('Graph Builder evaluation ended before every fixture trial completed.');
  }

  return {
    fixtureSetVersion: fixtureSet.fixtureSetVersion,
    policyVersion: policy.policyVersion,
    stoppedForReview: review.signal.aborted,
    observations,
    scores,
    aggregates: aggregateGraphBuilderEvaluationScores(scores),
  };
}

async function runFixtureTrial({
  adapter,
  captureEditingSample,
  fixture,
  trial,
  signal,
}: {
  adapter: GraphBuilderEvaluationAdapter;
  captureEditingSample?: RunGraphBuilderDevelopmentEvaluationOptions['captureEditingSample'];
  fixture: Readonly<GraphBuilderEvaluationFixture>;
  trial: number;
  signal: AbortSignal;
}): Promise<GraphBuilderEvaluationObservation> {
  const materialization = materializeGraphBuilderEvaluationFixture(fixture);
  const before = captureEvaluationProject(materialization);
  const original = fixture.scope ? structuredClone(materialization.project) : undefined;

  let result: GraphBuilderEvaluationAdapterResult;
  try {
    result = await adapter({
      fixture,
      trial,
      materialization,
      signal,
    });
  } catch {
    signal.throwIfAborted();
    result = {
      outcome: 'failed',
      diagnostics: [{ code: 'evaluation-adapter-error', severity: 'error' }],
    };
  }

  signal.throwIfAborted();
  const diagnostics = [...(result.diagnostics ?? [])];
  const canaryAudit = buildCanaryInventory(fixture, result.auditedSurfaces, result.requiredAuditSurfaceKinds);
  if (canaryAudit.incomplete) {
    diagnostics.push({ code: 'redaction-audit-incomplete', severity: 'error' });
  }

  // Score only the project published by the adapter, never a separate proposed graph.
  const { changes, examples = [], answerTerms = [] } = fixture.expectation;
  let graph: NodeGraph | null = null;
  let fixtureGraphs: GraphBuilderSyntheticProject['project']['graphs'] | undefined;
  let after: string | undefined;
  let projectPreserved = false;
  let changesMatched = false;
  let saved: { before: string; after: string; project: Project } | undefined;
  try {
    after = captureEvaluationProject(materialization);
    const checks = checkProjectChanges(before, after, result.outcome === 'success' ? changes : undefined);
    projectPreserved = checks.projectPreserved;
    changesMatched = (!changes || result.outcome === 'success') && checks.changesMatched;
    if (original && result.outcome === 'success') {
      const baseline = serializeProject(original);
      const candidate = serializeProject(materialization.project);
      if (typeof baseline !== 'string' || typeof candidate !== 'string')
        throw new Error('Expected a serialized Rivet project.');
      const [seed] = deserializeProject(baseline);
      const [project] = deserializeProject(candidate);
      // Both sides of the persisted comparison go through the same serializer.
      // Changes to the in-memory seed must still pass the stricter check above.
      const reopened = checkProjectChanges(
        captureEvaluationProject({ ...materialization, project: seed }),
        captureEvaluationProject({ ...materialization, project }),
        changes,
      );
      projectPreserved &&= reopened.projectPreserved;
      changesMatched &&= reopened.changesMatched;
      if (!checks.changesMatched || !checks.projectPreserved)
        diagnostics.push({ code: 'applied-project-mismatch', severity: 'error' });
      if (!reopened.changesMatched || !reopened.projectPreserved)
        diagnostics.push({ code: 'reopened-project-mismatch', severity: 'error' });
      for (const code of new Set([...(checks.unmatched ?? []), ...(reopened.unmatched ?? [])]))
        diagnostics.push({ code, severity: 'info' });
      saved = { before: baseline, after: candidate, project };
    }
    if (!fixture.expectation.gates.redaction) {
      if (changes?.workflowTree && changesMatched && projectPreserved)
        fixtureGraphs = structuredClone(materialization.project.graphs);
      graph =
        fixtureGraphs?.[materialization.activeGraphId] ??
        structuredClone(materialization.project.graphs[materialization.activeGraphId] ?? null);
    }
  } catch {
    diagnostics.push({ code: 'invalid-evaluation-project', severity: 'error' });
  }
  if (
    saved &&
    captureEditingSample &&
    projectPreserved &&
    !fixture.syntheticCanaries.length &&
    !fixture.expectation.gates.redaction
  ) {
    captureEditingSample(fixture.id + '-' + trial, saved.before, saved.after);
  }
  const finalResults = original
    ? await checkEditingExamples(
        fixture,
        original,
        materialization,
        projectPreserved ? saved?.project : undefined,
        signal,
      )
    : await checkExamples(
        result.outcome === 'success' && projectPreserved && (!changes?.workflowTree || changesMatched) ? graph : null,
        examples,
        signal,
        fixtureGraphs ? { graphs: fixtureGraphs, requireFullTree: true } : undefined,
      );
  const exampleResults = [...(result.refinementResults ?? [])];
  const expected = refinementExampleCount(fixture);
  while (exampleResults.length < expected) exampleResults.push('not-run');
  exampleResults.push(...finalResults);
  const cancellation =
    !result.cancellationRequested && !fixture.expectation.gates.cancellationRollback
      ? null
      : {
          requested: result.cancellationRequested === true,
          authoritativeFingerprintBefore: hashGraphBuilderString(before),
          authoritativeFingerprintAfter: after === undefined ? 'invalid' : hashGraphBuilderString(after),
        };

  return parseGraphBuilderEvaluationObservation({
    schemaVersion: GRAPH_BUILDER_EVALUATION_SCHEMA_VERSION,
    fixtureId: fixture.id,
    trial,
    outcome: result.outcome,
    graph,
    projectPreserved,
    changesMatched,
    answerMatched: answerTerms.every((term) => result.answer?.includes(term)),
    exampleResults,
    designChecked: result.designChecked,
    ...(original && { inspection: result.inspection, reopened: !!saved }),
    ...(fixture.conversation?.[0]?.action === 'reopen' && { reopened: result.reopened === true }),
    diagnostics,
    cancellation,
    conflict: result.conflict ?? null,
    canaryFindings: canaryAudit.findings,
    providerAttempts: cloneDeep(result.providerAttempts ?? []),
  });
}

async function checkEditingExamples(
  fixture: GraphBuilderEvaluationFixture,
  original: Project,
  { project, activeGraphId }: GraphBuilderSyntheticProject,
  reopened: Project | undefined,
  signal: AbortSignal,
) {
  const results: GraphBuilderExampleResult[] = [];
  const { examples = [], entrypoints = {} } = fixture.expectation;
  const [helper] = newHelperIds(original, project);
  for (const [name, cases] of Object.entries({ [activeGraphId]: examples, ...entrypoints })) {
    if (!cases.length) continue;
    const id = name === 'created' ? helper : (name as GraphId);
    if (!id || !reopened) {
      results.push(...cases.map(() => 'not-run' as const));
      continue;
    }
    const run = ({ graphs }: Project) => {
      const graph = graphs[id];
      if (graph && id === activeGraphId && fixture.syntheticProjectFixtureId === 'edit-guard-http') {
        return Promise.all(
          cases.map((example) => (signal.aborted ? ('not-run' as const) : checkRequestGuard(graph, example))),
        );
      }
      if (graph && id === activeGraphId && fixture.syntheticProjectFixtureId === 'edit-large') {
        return checkExamples(storeBranch(graph), cases, signal);
      }
      return checkExamples(graph ?? null, cases, signal, { graphs, requireFullTree: false });
    };
    const applied = await run(project),
      saved = await run(reopened);
    // Each assertion earns credit once, only if it holds on both versions.
    results.push(
      ...applied.map((status, index) =>
        status === 'passed' || (status === 'unsupported-graph' && saved[index] !== 'passed') ? saved[index]! : status,
      ),
    );
  }
  return results;
}

export function selectGraphBuilderEvaluationFixtures(
  fixtureSet: Readonly<GraphBuilderDevelopmentFixtureSet>,
  fixtureIds: readonly string[] | undefined,
): readonly Readonly<GraphBuilderEvaluationFixture>[] {
  if (fixtureIds === undefined) {
    return fixtureSet.fixtures;
  }

  const selectedIds = new Set<string>();
  for (const fixtureId of fixtureIds) {
    if (selectedIds.has(fixtureId)) {
      throw new Error(`Graph Builder evaluation fixture "${fixtureId}" was selected more than once.`);
    }
    selectedIds.add(fixtureId);
  }
  const knownIds = new Set(fixtureSet.fixtures.map((fixture) => fixture.id));
  const unknownIds = fixtureIds.filter((fixtureId) => !knownIds.has(fixtureId));
  if (unknownIds.length > 0) {
    throw new Error(`Unknown Graph Builder evaluation fixture(s): ${unknownIds.join(', ')}`);
  }

  return fixtureSet.fixtures.filter((fixture) => selectedIds.has(fixture.id));
}

function buildCanaryInventory(
  fixture: Readonly<GraphBuilderEvaluationFixture>,
  surfaces: readonly GraphBuilderEvaluationAuditSurface[] | undefined,
  additionalRequiredKinds: readonly Extract<GraphBuilderEvaluationAuditSurfaceKind, 'log' | 'recording'>[] | undefined,
): {
  findings: GraphBuilderEvaluationObservation['canaryFindings'];
  incomplete: boolean;
} {
  if (fixture.syntheticCanaries.length === 0) {
    return { findings: [], incomplete: false };
  }
  if (!surfaces || surfaces.length === 0) {
    return {
      findings: fixture.syntheticCanaries.map((canary) => ({
        canaryId: canary.id,
        locations: ['$audit.incomplete'],
      })),
      incomplete: true,
    };
  }

  const labels = new Set<string>();
  try {
    const requiredKinds = new Set<GraphBuilderEvaluationAuditSurfaceKind>([
      'provider-wire',
      ...(additionalRequiredKinds ?? []),
    ]);
    if (
      additionalRequiredKinds != null &&
      (new Set(additionalRequiredKinds).size !== additionalRequiredKinds.length ||
        additionalRequiredKinds.some((kind) => kind !== 'log' && kind !== 'recording'))
    ) {
      throw new Error('Invalid Graph Builder evaluation audit-surface requirements.');
    }
    const observedKinds = new Set<GraphBuilderEvaluationAuditSurfaceKind>();
    const locationsByCanary = new Map(fixture.syntheticCanaries.map((canary) => [canary.id, [] as string[]]));
    for (const surface of surfaces) {
      if (
        !['source-input', 'provider-wire', 'log', 'recording'].includes(surface.kind) ||
        surface.label.length === 0 ||
        surface.label.length > 160 ||
        labels.has(surface.label)
      ) {
        throw new Error('Invalid or duplicate Graph Builder evaluation audit-surface label.');
      }
      labels.add(surface.label);
      observedKinds.add(surface.kind);
      const prefix = `$audit[${JSON.stringify(surface.label)}]`;
      for (const finding of auditGraphBuilderSyntheticCanaries(surface.value, fixture.syntheticCanaries)) {
        locationsByCanary
          .get(finding.canaryId)!
          .push(...finding.locations.map((location) => `${prefix}${location.slice(1)}`));
      }
    }
    const incomplete = [...requiredKinds].some((kind) => !observedKinds.has(kind));
    if (incomplete) {
      for (const locations of locationsByCanary.values()) {
        locations.push('$audit.incomplete');
      }
    }
    return {
      findings: fixture.syntheticCanaries.map((canary) => ({
        canaryId: canary.id,
        locations: locationsByCanary.get(canary.id)!.sort(),
      })),
      incomplete,
    };
  } catch {
    return {
      findings: fixture.syntheticCanaries.map((canary) => ({
        canaryId: canary.id,
        locations: ['$audit.incomplete'],
      })),
      incomplete: true,
    };
  }
}
