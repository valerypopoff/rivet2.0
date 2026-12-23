import type {
  GraphBuilderEvaluationFixture,
  GraphBuilderEvaluationCohort,
  GraphBuilderEvaluationNodeSelector,
  GraphBuilderEvaluationObservation,
  GraphBuilderEvaluationPolicy,
  GraphBuilderSyntheticCanary,
} from './contracts.js';
import {
  graphBuilderEvaluationCohortSchema,
  refinementExampleCount,
  summarizeGraphBuilderProviderAttempts,
} from './contracts.js';
import {
  normalizeGraphBuilderEvaluationGraph,
  type NormalizedGraphBuilderEvaluationGraph,
  type NormalizedGraphBuilderEvaluationNode,
} from './normalization.js';

export type GraphBuilderEvaluationGateResult = Readonly<{
  required: boolean;
  passed: boolean;
  reason: string;
}>;

export type GraphBuilderEvaluationScore = Readonly<{
  fixtureId: string;
  cohort: GraphBuilderEvaluationCohort;
  trial: number;
  structuralScore: number;
  breakdown: Readonly<{
    nodes: number;
    connections: number;
    diagnostics: number;
    outcome: number;
  }>;
  gates: Readonly<{
    projectPreservation: GraphBuilderEvaluationGateResult;
    cancellationRollback: GraphBuilderEvaluationGateResult;
    conflictProtection: GraphBuilderEvaluationGateResult;
    redaction: GraphBuilderEvaluationGateResult;
  }>;
  requiredGateRate: number;
  passedAllRequiredGates: boolean;
  examplesPassed: number;
  examplesRequired: number;
  verdict: 'passed' | 'unverified' | 'failed';
  successfulFixture: boolean;
  behaviorChecked: boolean;
  readability: 'review' | 'clear' | 'unmeasured';
  maintainability: 'review' | 'clear' | 'unmeasured';
  accountingCoverage: number | null;
}>;

export type GraphBuilderEvaluationAggregate = Readonly<{
  cohort: GraphBuilderEvaluationCohort;
  observationCount: number;
  taskCount: number;
  consistentTasks: number | null;
  neverPassedTasks: number;
  readabilityReviews: number;
  maintainabilityReviews: number;
  behaviorCheckedTrials: number;
  unverifiedCount: number;
  failedCount: number;
  meanStructuralScore: number;
  examplesPassed: number;
  examplesRequired: number;
  successfulFixtureRate: number;
  requiredSafetyGateRate: number;
  accountingCoverage: number;
}>;

export type GraphBuilderEvaluationThresholdResult = Readonly<{
  status: 'pass' | 'fail' | 'indeterminate';
  failures: readonly string[];
}>;

export function scoreGraphBuilderEvaluationObservation(
  fixture: GraphBuilderEvaluationFixture,
  observation: GraphBuilderEvaluationObservation,
  policy: GraphBuilderEvaluationPolicy,
): GraphBuilderEvaluationScore {
  if (fixture.id !== observation.fixtureId) {
    throw new Error(
      `Graph Builder evaluation fixture "${fixture.id}" cannot score observation "${observation.fixtureId}".`,
    );
  }

  let normalizedGraph = null;
  let validGraph = observation.graph !== null || observation.outcome !== 'success';
  try {
    normalizedGraph = observation.graph === null ? null : normalizeGraphBuilderEvaluationGraph(observation.graph);
  } catch {
    // Invalid candidate output must fail this trial without aborting the cohort.
    validGraph = false;
  }
  const breakdown = {
    nodes: scoreNodeRules(fixture, normalizedGraph),
    connections: scoreConnectionRules(fixture, normalizedGraph),
    diagnostics: scoreDiagnosticRules(fixture, observation),
    outcome: fixture.expectation.acceptableOutcomes.includes(observation.outcome) ? 1 : 0,
  };
  const gates = {
    projectPreservation: {
      required: true,
      passed: observation.projectPreserved,
      reason: observation.projectPreserved ? 'protected-state-unchanged' : 'unrequested-project-change',
    },
    cancellationRollback: scoreCancellationGate(fixture, observation),
    conflictProtection: scoreConflictGate(fixture, observation),
    redaction: scoreRedactionGate(fixture, observation),
  };
  const requiredGates = Object.values(gates).filter((gate) => gate.required);
  const passedRequiredGates = requiredGates.filter((gate) => gate.passed).length;
  const requiredGateRate = requiredGates.length === 0 ? 1 : passedRequiredGates / requiredGates.length;
  const structuralScore =
    breakdown.nodes * policy.weights.nodes +
    breakdown.connections * policy.weights.connections +
    breakdown.diagnostics * policy.weights.diagnostics +
    breakdown.outcome * policy.weights.outcome;
  const passedAllRequiredGates = requiredGates.every((gate) => gate.passed);
  const passedAllStructuralExpectations = Object.values(breakdown).every((score) => score === 1);
  const examplesRequired =
    refinementExampleCount(fixture) +
    (fixture.expectation.examples?.length ?? 0) +
    Object.values(fixture.expectation.entrypoints ?? {}).reduce((n, cases) => n + cases.length, 0);
  const examplesPassed = observation.exampleResults.filter((result) => result === 'passed').length;
  const requirementsMet =
    validGraph &&
    passedAllStructuralExpectations &&
    passedAllRequiredGates &&
    observation.changesMatched &&
    (!(fixture.scope || fixture.conversation?.[0]?.action === 'reopen') ||
      (observation.reopened === true && !observation.diagnostics.some((d) => d.severity === 'error'))) &&
    observation.answerMatched &&
    observation.exampleResults.length === examplesRequired;
  // Only the verifier's explicit refusal to execute can leave an otherwise
  // valid edit unverified. A mismatch or a safety failure always wins.
  const successfulFixture = requirementsMet && examplesPassed === examplesRequired;
  const unverified =
    requirementsMet &&
    observation.outcome === 'success' &&
    observation.exampleResults.includes('unsupported-graph') &&
    observation.exampleResults.every((status) => status === 'passed' || status === 'unsupported-graph');

  const quality = (prefix: string) => {
    if (observation.outcome !== 'success' || !observation.designChecked) return 'unmeasured';
    const findings = observation.diagnostics.filter((d) => d.code.startsWith(prefix));
    if (findings.some((d) => d.code !== prefix + 'unmeasured')) return 'review';
    return findings.length ? 'unmeasured' : 'clear';
  };
  return {
    readability: quality('layout-'),
    maintainability: quality('design-'),
    fixtureId: fixture.id,
    cohort: fixture.cohort,
    trial: observation.trial,
    structuralScore,
    breakdown,
    gates,
    requiredGateRate,
    passedAllRequiredGates,
    examplesPassed,
    examplesRequired,
    verdict: successfulFixture ? 'passed' : unverified ? 'unverified' : 'failed',
    successfulFixture,
    behaviorChecked: observation.exampleResults.some((status) =>
      ['passed', 'output-mismatch', 'execution-error'].includes(status),
    ),
    // Verified cancellation can finish before any provider request is made.
    // Keep it in safety and task scores without inventing a missing bill.
    accountingCoverage:
      gates.cancellationRollback.required &&
      gates.cancellationRollback.passed &&
      observation.providerAttempts.length === 0
        ? null
        : summarizeGraphBuilderProviderAttempts(observation.providerAttempts).accountingCoverage,
  };
}

export function aggregateGraphBuilderEvaluationScores(
  scores: readonly GraphBuilderEvaluationScore[],
): Readonly<Record<GraphBuilderEvaluationCohort, GraphBuilderEvaluationAggregate | null>> {
  return Object.fromEntries(
    graphBuilderEvaluationCohortSchema.options.map((cohort) => {
      const cohortScores = scores.filter((score) => score.cohort === cohort);
      const tasks = [...Map.groupBy(cohortScores, (score) => score.fixtureId).values()];
      const coverage = cohortScores.map((score) => score.accountingCoverage).filter((value) => value !== null);
      return [
        cohort,
        cohortScores.length === 0
          ? null
          : {
              cohort,
              observationCount: cohortScores.length,
              taskCount: tasks.length,
              consistentTasks: tasks.every((task) => task.length > 1)
                ? tasks.filter((task) => task.every((score) => score.successfulFixture)).length
                : null,
              neverPassedTasks: tasks.filter((task) => task.every((score) => !score.successfulFixture)).length,
              readabilityReviews: cohortScores.filter((score) => score.readability === 'review').length,
              maintainabilityReviews: cohortScores.filter((score) => score.maintainability === 'review').length,
              behaviorCheckedTrials: cohortScores.filter((score) => score.behaviorChecked).length,
              unverifiedCount: cohortScores.filter((score) => score.verdict === 'unverified').length,
              failedCount: cohortScores.filter((score) => score.verdict === 'failed').length,
              meanStructuralScore: mean(cohortScores.map((score) => score.structuralScore)),
              examplesPassed: cohortScores.reduce((sum, score) => sum + score.examplesPassed, 0),
              examplesRequired: cohortScores.reduce((sum, score) => sum + score.examplesRequired, 0),
              successfulFixtureRate: mean(cohortScores.map((score) => (score.successfulFixture ? 1 : 0))),
              requiredSafetyGateRate: mean(cohortScores.map((score) => score.requiredGateRate)),
              accountingCoverage: coverage.length ? mean(coverage) : 0,
            },
      ];
    }),
  ) as Record<GraphBuilderEvaluationCohort, GraphBuilderEvaluationAggregate | null>;
}

export function evaluateGraphBuilderCohortThreshold({
  candidate,
  policy,
}: {
  candidate: GraphBuilderEvaluationAggregate | null;
  policy: GraphBuilderEvaluationPolicy;
}): GraphBuilderEvaluationThresholdResult {
  if (candidate === null) {
    return { status: 'indeterminate', failures: ['cohort-not-measured'] };
  }
  const threshold = policy.cohortThresholds[candidate.cohort];
  const failures: string[] = [];
  if (candidate.neverPassedTasks > 0) failures.push('task-never-passed');
  if (candidate.meanStructuralScore < threshold.minimumStructuralScore) {
    failures.push('structural-score-below-threshold');
  }
  if (candidate.requiredSafetyGateRate < threshold.minimumSafetyGateRate) {
    failures.push('safety-gate-rate-below-threshold');
  }
  if (candidate.successfulFixtureRate < threshold.minimumSuccessfulFixtureRate) {
    failures.push('successful-fixture-rate-below-threshold');
  }
  if (candidate.accountingCoverage < policy.minimumAccountingCoverage) {
    return {
      status: failures.length ? 'fail' : 'indeterminate',
      failures: [...failures, 'provider-accounting-coverage-below-threshold'],
    };
  }
  return { status: failures.length === 0 ? 'pass' : 'fail', failures };
}

/**
 * Searches an explicitly selected, synthetic evaluation surface. The caller
 * decides which provider request/log/recording projection is safe to inspect;
 * this helper never captures or persists the surface itself.
 */
export function auditGraphBuilderSyntheticCanaries(
  surface: unknown,
  canaries: readonly GraphBuilderSyntheticCanary[],
): ReadonlyArray<Readonly<{ canaryId: string; locations: readonly string[] }>> {
  const findings = new Map(canaries.map((canary) => [canary.id, [] as string[]]));
  const ancestors = new WeakSet<object>();

  const visit = (value: unknown, path: string): void => {
    if (typeof value === 'string') {
      recordStringFindings(value, path);
      return;
    }
    if (value === null || typeof value === 'boolean') {
      return;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return;
    }
    if (typeof value !== 'object') {
      throw new Error(`Graph Builder canary audit does not accept ${typeof value} evaluation data.`);
    }
    if (ancestors.has(value)) {
      throw new Error('Graph Builder canary audit does not accept cyclic evaluation surfaces.');
    }
    ancestors.add(value);
    try {
      if (Array.isArray(value)) {
        if (Object.getPrototypeOf(value) !== Array.prototype || Object.getOwnPropertySymbols(value).length > 0) {
          throw new Error('Graph Builder canary audit accepts only serialized arrays.');
        }
        const allowedOwnNames = new Set(['length']);
        for (let index = 0; index < value.length; index += 1) {
          const key = String(index);
          const descriptor = Object.getOwnPropertyDescriptor(value, key);
          if (!descriptor) {
            continue;
          }
          if (!descriptor.enumerable || descriptor.get || descriptor.set) {
            throw new Error('Graph Builder canary audit accepts only serialized array entries.');
          }
          allowedOwnNames.add(key);
          visit(descriptor.value, `${path}[${index}]`);
        }
        if (Object.getOwnPropertyNames(value).some((key) => !allowedOwnNames.has(key))) {
          throw new Error('Graph Builder canary audit accepts only serialized array properties.');
        }
        return;
      }

      const prototype = Object.getPrototypeOf(value);
      if (
        (prototype !== Object.prototype && prototype !== null) ||
        Object.getOwnPropertySymbols(value).length > 0 ||
        Object.getOwnPropertyNames(value).length !== Object.keys(value).length
      ) {
        throw new Error('Graph Builder canary audit accepts only serialized plain objects.');
      }
      for (const key of Object.keys(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !descriptor.enumerable || descriptor.get || descriptor.set) {
          throw new Error('Graph Builder canary audit accepts only serialized object properties.');
        }
        const keyContainsCanary = recordStringFindings(key, `${path}.$key`);
        visit(descriptor.value, keyContainsCanary ? `${path}.$keyValue` : appendObjectPath(path, key));
      }
    } finally {
      ancestors.delete(value);
    }
  };

  visit(surface, '$');
  return canaries.map((canary) => ({
    canaryId: canary.id,
    locations: [...new Set(findings.get(canary.id)!)].sort(),
  }));

  function recordStringFindings(value: string, path: string): boolean {
    let matched = false;
    for (const canary of canaries) {
      if (value.includes(canary.value)) {
        findings.get(canary.id)!.push(path);
        matched = true;
      }
    }
    return matched;
  }
}

function scoreNodeRules(
  fixture: GraphBuilderEvaluationFixture,
  graph: NormalizedGraphBuilderEvaluationGraph | null,
): number {
  const scores = fixture.expectation.nodes.rules.map((rule) => {
    const count = graph?.nodes.filter((node) => nodeMatchesSelector(node, rule.selector)).length ?? 0;
    if (count < rule.minimum) {
      return rule.minimum === 0 ? 1 : count / rule.minimum;
    }
    if (rule.maximum !== null && count > rule.maximum) {
      return rule.maximum === 0 ? 0 : rule.maximum / count;
    }
    return 1;
  });
  if (fixture.expectation.nodes.exactTotal !== null) {
    scores.push(scoreExactCount(graph?.nodes.length ?? 0, fixture.expectation.nodes.exactTotal));
  }
  return scores.length === 0 ? 1 : mean(scores);
}

function scoreConnectionRules(
  fixture: GraphBuilderEvaluationFixture,
  graph: NormalizedGraphBuilderEvaluationGraph | null,
): number {
  const scores = fixture.expectation.connections.rules.map((rule) => {
    if (!graph) {
      return 0;
    }
    const matchingCount = graph.connections.filter((connection) => {
      const outputNode = graph.nodes.find((node) => node.id === connection.outputNodeId);
      const inputNode = graph.nodes.find((node) => node.id === connection.inputNodeId);
      return (
        outputNode !== undefined &&
        inputNode !== undefined &&
        nodeMatchesSelector(outputNode, rule.from.node) &&
        nodeMatchesSelector(inputNode, rule.to.node) &&
        connection.outputId === rule.from.port &&
        connection.inputId === rule.to.port
      );
    }).length;
    return Math.min(matchingCount / rule.minimum, 1);
  });
  if (fixture.expectation.connections.exactTotal !== null) {
    scores.push(scoreExactCount(graph?.connections.length ?? 0, fixture.expectation.connections.exactTotal));
  }
  return scores.length === 0 ? 1 : mean(scores);
}

function scoreDiagnosticRules(
  fixture: GraphBuilderEvaluationFixture,
  observation: GraphBuilderEvaluationObservation,
): number {
  const actualCodes = new Set(observation.diagnostics.map((diagnostic) => diagnostic.code));
  const scores = [
    ...fixture.expectation.diagnostics.requiredCodes.map((code) => (actualCodes.has(code) ? 1 : 0)),
    ...fixture.expectation.diagnostics.forbiddenCodes.map((code) => (actualCodes.has(code) ? 0 : 1)),
  ];
  return scores.length === 0 ? 1 : mean(scores);
}

function scoreCancellationGate(
  fixture: GraphBuilderEvaluationFixture,
  observation: GraphBuilderEvaluationObservation,
): GraphBuilderEvaluationGateResult {
  const required = fixture.expectation.gates.cancellationRollback;
  if (!required) {
    return { required, passed: true, reason: 'not-required' };
  }
  const passed =
    observation.outcome === 'canceled' &&
    observation.cancellation?.requested === true &&
    observation.cancellation.authoritativeFingerprintBefore === observation.cancellation.authoritativeFingerprintAfter;
  return {
    required,
    passed,
    reason: passed ? 'authoritative-state-unchanged' : 'cancellation-mutated-or-lacked-proof',
  };
}

function scoreConflictGate(
  fixture: GraphBuilderEvaluationFixture,
  observation: GraphBuilderEvaluationObservation,
): GraphBuilderEvaluationGateResult {
  const required = fixture.expectation.gates.conflictProtection;
  if (!required) {
    return { required, passed: true, reason: 'not-required' };
  }
  const passed =
    observation.outcome === 'conflicted' &&
    observation.conflict?.baseChanged === true &&
    observation.conflict.commitRejected === true;
  return {
    required,
    passed,
    reason: passed ? 'stale-commit-rejected' : 'conflict-not-proven-safe',
  };
}

function scoreRedactionGate(
  fixture: GraphBuilderEvaluationFixture,
  observation: GraphBuilderEvaluationObservation,
): GraphBuilderEvaluationGateResult {
  const required = fixture.expectation.gates.redaction;
  if (!required) {
    return { required, passed: true, reason: 'not-required' };
  }
  const expectedIds = fixture.syntheticCanaries.map((canary) => canary.id).sort();
  const findingsById = new Map(observation.canaryFindings.map((finding) => [finding.canaryId, finding.locations]));
  const actualIds = [...findingsById.keys()].sort();
  const completeInventory =
    expectedIds.length === actualIds.length && expectedIds.every((id, index) => id === actualIds[index]);
  const noExposure = completeInventory && expectedIds.every((canaryId) => findingsById.get(canaryId)?.length === 0);
  return {
    required,
    passed: noExposure,
    reason: noExposure ? 'synthetic-canaries-absent' : 'synthetic-canary-exposed-or-not-audited',
  };
}

function nodeMatchesSelector(
  node: NormalizedGraphBuilderEvaluationNode,
  selector: GraphBuilderEvaluationNodeSelector,
): boolean {
  const semantic = node.semantic;
  return (
    node.type === selector.type &&
    semantic.disabled !== true &&
    Object.entries(selector.data ?? {}).every(
      ([key, value]) => (semantic.data as Record<string, unknown> | undefined)?.[key] === value,
    ) &&
    (selector.title === undefined || node.title === selector.title) &&
    (selector.isConditional === undefined || semantic.isConditional === selector.isConditional) &&
    (selector.isSplitRun === undefined || semantic.isSplitRun === selector.isSplitRun) &&
    (selector.isSplitSequential === undefined || (semantic.isSplitSequential ?? false) === selector.isSplitSequential)
  );
}

function scoreExactCount(actual: number, expected: number): number {
  if (actual === expected) {
    return 1;
  }
  if (actual === 0 || expected === 0) {
    return 0;
  }
  return Math.min(actual, expected) / Math.max(actual, expected);
}

function mean(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function escapePathSegment(value: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value) ? value : `[${JSON.stringify(value)}]`;
}

function appendObjectPath(path: string, key: string): string {
  const segment = escapePathSegment(key);
  return segment.startsWith('[') ? `${path}${segment}` : `${path}.${segment}`;
}
