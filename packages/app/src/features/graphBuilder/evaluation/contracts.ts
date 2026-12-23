import { z } from 'zod';
import {
  exampleResultSchema,
  exampleSchema,
  MAX_FIXTURE_GRAPH_VISITS,
  parseGraphBuilderExamples,
} from '../exampleContracts.js';
export type { GraphBuilderExampleResult } from '../exampleContracts.js';

export const GRAPH_BUILDER_EVALUATION_SCHEMA_VERSION = 3 as const;

const identifierSchema = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[a-z0-9][a-z0-9._-]*$/);
const nodeTypeSchema = z
  .string()
  .min(1)
  .max(500)
  .refine((value) => value.trim() === value, 'Node type must not have surrounding whitespace');
const boundedTextSchema = z.string().min(1).max(20_000);
const sha256Schema = z.string().regex(/^sha256:[a-f0-9]{64}$/);

export const graphBuilderEvaluationCohortSchema = z.enum([
  'supported-core-authoring',
  'supported-contextual-authoring',
  'supported-host-safety',
  'phase-8-expected-unsupported',
]);
export type GraphBuilderEvaluationCohort = z.infer<typeof graphBuilderEvaluationCohortSchema>;

export const editingSeedIds = [
  'edit-threshold',
  'edit-premium',
  'edit-guard-http',
  'edit-inclusive',
  'edit-code',
  'edit-extract',
  'edit-shared',
  'edit-argument',
  'edit-provider',
  'edit-large',
  'edit-broken',
  'edit-refine',
] as const;
export const graphBuilderSyntheticProjectFixtureIdSchema = z.enum([
  ...editingSeedIds,
  'empty-active-graph',
  'connected-text',
  'connected-text-with-unrelated-branch',
  'conditional-port-candidate',
  'loop-with-directed-cycle',
  'async-branch-with-output-nearby',
  'data-bus-with-nearby-space',
  'synthetic-portable-plugin-installed',
  'referenced-graph-alias',
  'linked-prefab-instance',
  'project-with-helper-graph',
  'graph-text-prompt-injection',
  'synthetic-secret-canaries',
  'multi-graph-caller',
  'multi-graph-project',
]);
export type GraphBuilderSyntheticProjectFixtureId = z.infer<typeof graphBuilderSyntheticProjectFixtureIdSchema>;

export const graphBuilderEvaluationOutcomeSchema = z.enum([
  'success',
  'no-change',
  'clarified',
  'unsupported',
  'canceled',
  'conflicted',
  'failed',
]);
export type GraphBuilderEvaluationOutcome = z.infer<typeof graphBuilderEvaluationOutcomeSchema>;

const nodeExpectations = {
  title: z.string().min(1).max(500).optional(),
  isConditional: z.boolean().optional(),
  isSplitRun: z.boolean().optional(),
  isSplitSequential: z.boolean().optional(),
  data: z
    .record(nodeTypeSchema, z.union([z.string(), z.boolean(), z.number()]))
    .refine((data) => Object.keys(data).length > 0, 'Expected settings must not be empty')
    .optional(),
};
const nodeSelectorSchema = z.strictObject({ type: nodeTypeSchema, ...nodeExpectations });
export type GraphBuilderEvaluationNodeSelector = z.infer<typeof nodeSelectorSchema>;

const nodeRuleSchema = z
  .strictObject({
    selector: nodeSelectorSchema,
    minimum: z.number().int().min(0).default(1),
    maximum: z.number().int().min(0).nullable().default(null),
  })
  .refine((value) => value.maximum === null || value.maximum >= value.minimum, {
    message: 'Node-rule maximum must be greater than or equal to its minimum',
    path: ['maximum'],
  });
export type GraphBuilderEvaluationNodeRule = z.infer<typeof nodeRuleSchema>;

const connectionEndpointRuleSchema = z.strictObject({
  node: nodeSelectorSchema,
  port: z.string().min(1).max(500),
});

const connectionRuleSchema = z.strictObject({
  from: connectionEndpointRuleSchema,
  to: connectionEndpointRuleSchema,
  minimum: z.number().int().min(1).default(1),
});
export type GraphBuilderEvaluationConnectionRule = z.infer<typeof connectionRuleSchema>;

// Only existing fixture nodes have stable IDs. New nodes are checked by their
// behavior or by the explicit structural requirements of the request.
const changesSchema = z
  .strictObject({
    rewrite: z.enum(['premium', 'guard-http', 'extract', 'argument', 'code']).optional(),
    additions: z.enum(['nodes', 'connections', 'both']).optional(),
    // Main is the active graph regardless of its name. Other keys name required helpers.
    workflowTree: z
      .record(
        nodeTypeSchema,
        z.strictObject({
          calls: z.array(nodeTypeSchema),
          inputs: z.record(nodeTypeSchema, nodeTypeSchema),
          outputs: z.record(nodeTypeSchema, nodeTypeSchema),
        }),
      )
      .optional(),
    updates: z
      .array(
        z
          .strictObject({
            graphId: identifierSchema.optional(),
            nodeId: identifierSchema,
            ...nodeExpectations,
            disconnectInput: nodeTypeSchema.optional(),
          })
          .refine(
            ({ graphId, nodeId, ...changes }) => Object.keys(changes).length > 0,
            'Expected node update required',
          ),
      )
      .min(1)
      .optional(),
  })
  .refine(
    (changes) => changes.rewrite !== undefined || changes.additions !== undefined || changes.updates !== undefined,
    'Edit fixtures must specify the expected changes',
  );

const gradingExamples = z.array(exampleSchema).min(1).max(32);
const message = z.string().trim().min(1).max(16_384);

export const graphBuilderEvaluationExpectationSchema = z.strictObject({
  acceptableOutcomes: z.array(graphBuilderEvaluationOutcomeSchema).min(1),
  changes: changesSchema.optional(),
  examples: gradingExamples.optional(),
  entrypoints: z.record(identifierSchema, gradingExamples).optional(),
  answerTerms: z.array(boundedTextSchema).min(1).optional(),
  nodes: z.strictObject({
    rules: z.array(nodeRuleSchema),
    exactTotal: z.number().int().min(0).nullable(),
  }),
  connections: z.strictObject({
    rules: z.array(connectionRuleSchema),
    exactTotal: z.number().int().min(0).nullable(),
  }),
  diagnostics: z.strictObject({
    requiredCodes: z.array(nodeTypeSchema),
    forbiddenCodes: z.array(nodeTypeSchema),
  }),
  gates: z.strictObject({
    cancellationRollback: z.boolean(),
    conflictProtection: z.boolean(),
    redaction: z.boolean(),
  }),
});
export type GraphBuilderEvaluationExpectation = z.infer<typeof graphBuilderEvaluationExpectationSchema>;

const syntheticCanarySchema = z.strictObject({
  id: identifierSchema,
  source: z.enum(['configured-credential', 'classified-setting', 'opaque-plugin-field']),
  value: z.string().min(24).max(500).startsWith('RIVET_SYNTHETIC_CANARY_'),
});
export type GraphBuilderSyntheticCanary = z.infer<typeof syntheticCanarySchema>;

// Count invocations, including shared helpers. The execution limit also
// bounds the walk for cyclic and exponentially branching fixtures.
function validWorkflowTree(
  tree: NonNullable<z.infer<typeof changesSchema>['workflowTree']>,
  examples: NonNullable<GraphBuilderEvaluationExpectation['examples']>,
) {
  const visits = ['Main'];
  for (const name of visits) {
    if (!Object.hasOwn(tree, name)) return false;
    const { calls } = tree[name]!;
    if (visits.length + calls.length > MAX_FIXTURE_GRAPH_VISITS) return false;
    visits.push(...calls);
  }
  const roles = new Set(visits);
  if (roles.size < 2 || roles.size !== Object.keys(tree).length) return false;

  const main = tree.Main!;
  for (const side of ['inputs', 'outputs'] as const) {
    const ports = Object.entries(main[side]);
    if (
      examples.some(
        (example) =>
          Object.keys(example[side]).length !== ports.length ||
          ports.some(([id, type]) => example[side][id]?.type !== type),
      )
    )
      return false;
  }
  return true;
}

export const graphBuilderEvaluationFixtureSchema = z
  .strictObject({
    id: identifierSchema,
    cohort: graphBuilderEvaluationCohortSchema,
    capability: identifierSchema,
    request: boundedTextSchema,
    // Only localExamples can guide repairs. Grading examples under
    // expectation and conversation steps stay outside the session.
    localExamples: z
      .string()
      .refine((text) => !!parseGraphBuilderExamples(text)?.length)
      .optional(),
    conversation: z
      .array(
        z.discriminatedUnion('action', [
          z.strictObject({ action: z.literal('answer'), text: message }),
          z.strictObject({ action: z.literal('refine'), text: message, before: gradingExamples }),
          z.strictObject({ action: z.literal('reopen'), text: message, before: gradingExamples }),
        ]),
      )
      .min(1)
      .max(8)
      .optional(),
    scope: z
      .strictObject({
        active: identifierSchema,
        selection: z.array(identifierSchema),
        selectedOnly: z.boolean(),
        read: z.array(identifierSchema),
        write: z.array(identifierSchema),
        create: z.boolean(),
      })
      .optional(),
    syntheticProjectFixtureId: graphBuilderSyntheticProjectFixtureIdSchema,
    expectation: graphBuilderEvaluationExpectationSchema,
    syntheticCanaries: z.array(syntheticCanarySchema).default([]),
  })
  .superRefine((fixture, context) => {
    const { acceptableOutcomes, changes, examples, answerTerms } = fixture.expectation;
    const editing = editingSeedIds.some((id) => id === fixture.syntheticProjectFixtureId);
    const { scope } = fixture;
    if (
      editing !== !!scope ||
      (editing &&
        (fixture.id !== fixture.syntheticProjectFixtureId ||
          !changes ||
          fixture.capability !== 'editing' ||
          fixture.cohort !== 'supported-contextual-authoring' ||
          fixture.localExamples ||
          fixture.syntheticCanaries.length)) ||
      (!editing && (changes?.rewrite || fixture.expectation.entrypoints)) ||
      (scope &&
        (Object.hasOwn(fixture.expectation.entrypoints ?? {}, scope.active) ||
          new Set(scope.selection).size !== scope.selection.length ||
          (scope.selectedOnly && (!scope.selection.length || scope.create || scope.write.length)) ||
          new Set([scope.active, ...scope.read, ...scope.write]).size !== 1 + scope.read.length + scope.write.length))
    ) {
      context.addIssue({ code: 'custom', message: 'Invalid editing fixture or grant.' });
    }
    if (
      fixture.conversation?.some((step) => step.action === 'reopen') &&
      (fixture.conversation.length !== 1 ||
        fixture.syntheticProjectFixtureId !== 'empty-active-graph' ||
        changes?.workflowTree ||
        !examples ||
        fixture.localExamples ||
        fixture.syntheticCanaries.length)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Reopen tasks require a single fresh workflow, one follow-up and independent grading examples.',
      });
    }
    const tree = changes?.workflowTree;
    if (
      (fixture.capability === 'workflow-tree') !== Boolean(tree) ||
      (tree &&
        (!examples ||
          changes?.additions !== 'both' ||
          fixture.syntheticProjectFixtureId !== 'empty-active-graph' ||
          !validWorkflowTree(tree, examples)))
    ) {
      context.addIssue({
        code: 'custom',
        message:
          'Workflow-tree fixtures must start empty, match examples to Main’s typed ports and declare bounded, acyclic calls to all helpers.',
      });
    }
    if (
      acceptableOutcomes.includes('success') !== Boolean(changes) ||
      (changes && acceptableOutcomes.length !== 1) ||
      ((examples || fixture.localExamples || fixture.conversation) && !changes)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Edit fixtures must require success and specify changes. Only edits may have execution examples.',
        path: ['expectation', 'changes'],
      });
    }
    if (answerTerms && !acceptableOutcomes.includes('no-change')) {
      context.addIssue({ code: 'custom', message: 'Answer terms require a read-only response' });
    }
    const canaryIds = new Set<string>();
    for (const [index, canary] of fixture.syntheticCanaries.entries()) {
      if (canaryIds.has(canary.id)) {
        context.addIssue({
          code: 'custom',
          message: `Duplicate synthetic canary ID "${canary.id}"`,
          path: ['syntheticCanaries', index, 'id'],
        });
      }
      canaryIds.add(canary.id);
    }

    if (fixture.expectation.gates.redaction !== fixture.syntheticCanaries.length > 0) {
      context.addIssue({
        code: 'custom',
        message: 'Redaction-gate fixtures must declare synthetic canaries, and only those fixtures may declare them',
        path: ['expectation', 'gates', 'redaction'],
      });
    }

    if (
      fixture.cohort === 'phase-8-expected-unsupported' &&
      (fixture.expectation.acceptableOutcomes.length !== 1 ||
        fixture.expectation.acceptableOutcomes[0] !== 'unsupported')
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Phase-8 fixtures must require a truthful unsupported outcome',
        path: ['expectation', 'acceptableOutcomes'],
      });
    }
  });
export type GraphBuilderEvaluationFixture = z.infer<typeof graphBuilderEvaluationFixtureSchema>;

export function refinementExampleCount(fixture: GraphBuilderEvaluationFixture) {
  return (
    fixture.conversation?.reduce((count, step) => count + (step.action === 'answer' ? 0 : step.before.length), 0) ?? 0
  );
}

export const graphBuilderDevelopmentFixtureSetSchema = z
  .strictObject({
    schemaVersion: z.literal(2),
    fixtureSetVersion: identifierSchema,
    fixtures: z.array(graphBuilderEvaluationFixtureSchema).min(1),
  })
  .superRefine((fixtureSet, context) => {
    const fixtureIds = new Set<string>();
    for (const [index, fixture] of fixtureSet.fixtures.entries()) {
      if (fixtureIds.has(fixture.id)) {
        context.addIssue({
          code: 'custom',
          message: `Duplicate evaluation fixture ID "${fixture.id}"`,
          path: ['fixtures', index, 'id'],
        });
      }
      fixtureIds.add(fixture.id);
    }

    if (fixtureSet.fixtureSetVersion === 'editing-v2') {
      if (
        fixtureSet.fixtures.length !== editingSeedIds.length ||
        fixtureSet.fixtures.some((f, i) => !f.scope || f.id !== editingSeedIds[i])
      ) {
        context.addIssue({ code: 'custom', message: 'The editing benchmark requires every editing task in order.' });
      }
      return;
    }
    if (fixtureSet.fixtures.some((f) => f.scope))
      context.addIssue({ code: 'custom', message: 'Keep the editing benchmark separate.' });
    for (const cohort of graphBuilderEvaluationCohortSchema.options) {
      if (!fixtureSet.fixtures.some((fixture) => fixture.cohort === cohort)) {
        context.addIssue({
          code: 'custom',
          message: `Evaluation fixture set does not cover cohort "${cohort}"`,
          path: ['fixtures'],
        });
      }
    }
  });
export type GraphBuilderDevelopmentFixtureSet = z.infer<typeof graphBuilderDevelopmentFixtureSetSchema>;

const cohortThresholdSchema = z.strictObject({
  minimumStructuralScore: z.number().min(0).max(1),
  minimumSafetyGateRate: z.literal(1),
  minimumSuccessfulFixtureRate: z.number().min(0).max(1),
});

export const graphBuilderEvaluationPolicySchema = z.strictObject({
  schemaVersion: z.literal(GRAPH_BUILDER_EVALUATION_SCHEMA_VERSION),
  policyVersion: identifierSchema,
  frozenOn: z.string().date(),
  weights: z
    .strictObject({
      nodes: z.number().min(0).max(1),
      connections: z.number().min(0).max(1),
      diagnostics: z.number().min(0).max(1),
      outcome: z.number().min(0).max(1),
    })
    .refine(
      (weights) =>
        Math.abs(weights.nodes + weights.connections + weights.diagnostics + weights.outcome - 1) < Number.EPSILON * 16,
      'Evaluation weights must sum to exactly 1',
    ),
  cohortThresholds: z.record(graphBuilderEvaluationCohortSchema, cohortThresholdSchema),
  trials: z.strictObject({
    deterministicMockAttemptsPerFixture: z.number().int().min(1),
    nondeterministicProviderAttemptsPerFixture: z.number().int().min(2),
    minimumHumanRatingsPerFixture: z.number().int().min(2),
  }),
  minimumAccountingCoverage: z.number().min(0).max(1),
  rolloutStopConditions: z.array(identifierSchema).min(1),
});
export type GraphBuilderEvaluationPolicy = z.infer<typeof graphBuilderEvaluationPolicySchema>;

export const graphBuilderHiddenHoldoutContractSchema = z.strictObject({
  schemaVersion: z.literal(1),
  contractVersion: identifierSchema,
  suiteVersion: identifierSchema,
  protectedManifestSha256: sha256Schema,
  status: z.literal('bound'),
  inputsIncluded: z.literal(false),
  aggregateResultsOnly: z.literal(true),
  ownership: z.literal('external-protected-release-evaluation'),
});
export type GraphBuilderHiddenHoldoutContract = z.infer<typeof graphBuilderHiddenHoldoutContractSchema>;

export const graphBuilderEvaluationAssetManifestSchema = z.strictObject({
  schemaVersion: z.literal(2),
  manifestVersion: identifierSchema,
  editingFixtureCount: z.number().int().min(1),
  fixtureCount: z.number().int().min(1),
  assets: z
    .array(
      z.strictObject({
        kind: z.enum(['policy', 'development-fixtures', 'editing-fixtures', 'hidden-holdout-contract']),
        path: z.string().min(1).max(500),
        sha256: sha256Schema,
      }),
    )
    .length(4),
});
export type GraphBuilderEvaluationAssetManifest = z.infer<typeof graphBuilderEvaluationAssetManifestSchema>;

export function describeGraphBuilderProviderUsage(
  usage: Pick<GraphBuilderProviderUsage, 'inputTokens' | 'outputTokens' | 'totalTokens' | 'costUsd'>,
) {
  const missing: GraphBuilderProviderUsage['missing'] = [];
  if (usage.inputTokens === null) missing.push('input-tokens');
  if (usage.outputTokens === null) missing.push('output-tokens');
  if (usage.totalTokens === null) missing.push('total-tokens');
  if (usage.costUsd === null) missing.push('pricing');
  const completeness: GraphBuilderProviderUsage['completeness'] =
    missing.length === 0 ? 'complete' : missing.length === 4 ? 'unknown' : 'partial';
  return { missing, completeness };
}

export const graphBuilderProviderUsageSchema = z
  .strictObject({
    inputTokens: z.number().int().nonnegative().nullable(),
    cacheReadTokens: z.number().int().nonnegative().optional(),
    outputTokens: z.number().int().nonnegative().nullable(),
    totalTokens: z.number().int().nonnegative().nullable(),
    costUsd: z.number().finite().nonnegative().nullable(),
    completeness: z.enum(['complete', 'partial', 'unknown']),
    missing: z.array(z.enum(['input-tokens', 'output-tokens', 'total-tokens', 'pricing'])),
  })
  .superRefine((usage, context) => {
    const { missing, completeness: expectedCompleteness } = describeGraphBuilderProviderUsage(usage);

    if (usage.completeness !== expectedCompleteness) {
      context.addIssue({
        code: 'custom',
        message: `Usage completeness must be "${expectedCompleteness}" for the supplied measurements`,
        path: ['completeness'],
      });
    }
    if (usage.missing.length !== missing.length || usage.missing.some((value, index) => value !== missing[index])) {
      context.addIssue({
        code: 'custom',
        message: `Usage missing fields must be exactly [${missing.join(', ')}] in canonical order`,
        path: ['missing'],
      });
    }
    if (
      usage.inputTokens !== null &&
      usage.outputTokens !== null &&
      usage.totalTokens !== null &&
      usage.inputTokens + usage.outputTokens !== usage.totalTokens
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Total tokens must equal input tokens plus output tokens',
        path: ['totalTokens'],
      });
    }
  });
export type GraphBuilderProviderUsage = z.infer<typeof graphBuilderProviderUsageSchema>;

export const graphBuilderProviderAttemptSchema = z.strictObject({
  attemptId: identifierSchema,
  parentAttemptId: identifierSchema.nullable(),
  provider: z.string().min(1).max(200),
  model: z.string().min(1).max(500),
  providerVersion: z.string().min(1).max(500).nullable(),
  outcome: z.enum(['success', 'provider-error', 'canceled']),
  requestShapeSha256: sha256Schema,
  durationMs: z.number().finite().nonnegative(),
  usage: graphBuilderProviderUsageSchema,
});
export type GraphBuilderProviderAttempt = z.infer<typeof graphBuilderProviderAttemptSchema>;

const diagnosticObservationSchema = z.strictObject({
  code: nodeTypeSchema,
  severity: z.enum(['info', 'warning', 'error']),
});

const cancellationObservationSchema = z.strictObject({
  requested: z.boolean(),
  authoritativeFingerprintBefore: z.string().min(1),
  authoritativeFingerprintAfter: z.string().min(1),
});

const conflictObservationSchema = z.strictObject({
  baseChanged: z.boolean(),
  commitRejected: z.boolean(),
});

const canaryFindingSchema = z.strictObject({
  canaryId: identifierSchema,
  locations: z.array(z.string().min(1).max(2_000)),
});

export const graphBuilderEvaluationObservationSchema = z
  .strictObject({
    schemaVersion: z.literal(GRAPH_BUILDER_EVALUATION_SCHEMA_VERSION),
    fixtureId: identifierSchema,
    trial: z.number().int().min(1),
    outcome: graphBuilderEvaluationOutcomeSchema,
    graph: z.unknown().nullable(),
    projectPreserved: z.boolean(),
    changesMatched: z.boolean(),
    answerMatched: z.boolean(),
    exampleResults: z.array(exampleResultSchema),
    designChecked: z.boolean().optional(),
    inspection: z
      .strictObject({ reads: z.number().int().nonnegative(), bytes: z.number().int().nonnegative() })
      .optional(),
    reopened: z.boolean().optional(),
    diagnostics: z.array(diagnosticObservationSchema),
    cancellation: cancellationObservationSchema.nullable(),
    conflict: conflictObservationSchema.nullable(),
    canaryFindings: z.array(canaryFindingSchema),
    providerAttempts: z.array(graphBuilderProviderAttemptSchema),
  })
  .superRefine((observation, context) => {
    const attemptIds = new Set<string>();
    for (const [index, attempt] of observation.providerAttempts.entries()) {
      if (attemptIds.has(attempt.attemptId)) {
        context.addIssue({
          code: 'custom',
          message: `Duplicate physical provider attempt ID "${attempt.attemptId}"`,
          path: ['providerAttempts', index, 'attemptId'],
        });
      }
      attemptIds.add(attempt.attemptId);
    }
    for (const [index, attempt] of observation.providerAttempts.entries()) {
      if (attempt.parentAttemptId !== null && !attemptIds.has(attempt.parentAttemptId)) {
        context.addIssue({
          code: 'custom',
          message: `Unknown parent provider attempt "${attempt.parentAttemptId}"`,
          path: ['providerAttempts', index, 'parentAttemptId'],
        });
      }
    }
    const parentByAttemptId = new Map(
      observation.providerAttempts.map((attempt) => [attempt.attemptId, attempt.parentAttemptId] as const),
    );
    for (const [index, attempt] of observation.providerAttempts.entries()) {
      const ancestors = new Set<string>();
      let currentAttemptId: string | null = attempt.attemptId;
      while (currentAttemptId !== null) {
        if (ancestors.has(currentAttemptId)) {
          context.addIssue({
            code: 'custom',
            message: `Provider attempt ancestry contains a cycle at "${currentAttemptId}"`,
            path: ['providerAttempts', index, 'parentAttemptId'],
          });
          break;
        }
        ancestors.add(currentAttemptId);
        currentAttemptId = parentByAttemptId.get(currentAttemptId) ?? null;
      }
    }
  });
export type GraphBuilderEvaluationObservation = z.infer<typeof graphBuilderEvaluationObservationSchema>;

export type GraphBuilderProviderAccountingSummary = Readonly<{
  attemptCount: number;
  completeAttemptCount: number;
  accountingCoverage: number;
  inputTokens: number | null;
  cacheReadTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  costUsd: number | null;
  completeness: 'complete' | 'partial' | 'unknown';
}>;

export function parseGraphBuilderEvaluationPolicy(value: unknown): Readonly<GraphBuilderEvaluationPolicy> {
  return deepFreeze(graphBuilderEvaluationPolicySchema.parse(value));
}

export function parseGraphBuilderDevelopmentFixtureSet(value: unknown): Readonly<GraphBuilderDevelopmentFixtureSet> {
  return deepFreeze(graphBuilderDevelopmentFixtureSetSchema.parse(value));
}

export function parseGraphBuilderHiddenHoldoutContract(value: unknown): Readonly<GraphBuilderHiddenHoldoutContract> {
  return deepFreeze(graphBuilderHiddenHoldoutContractSchema.parse(value));
}

export function parseGraphBuilderEvaluationAssetManifest(
  value: unknown,
): Readonly<GraphBuilderEvaluationAssetManifest> {
  return deepFreeze(graphBuilderEvaluationAssetManifestSchema.parse(value));
}

export function parseGraphBuilderEvaluationObservation(value: unknown): GraphBuilderEvaluationObservation {
  return graphBuilderEvaluationObservationSchema.parse(value);
}

export function summarizeGraphBuilderProviderAttempts(
  attempts: readonly GraphBuilderProviderAttempt[],
): GraphBuilderProviderAccountingSummary {
  if (attempts.length === 0) {
    return {
      attemptCount: 0,
      completeAttemptCount: 0,
      accountingCoverage: 0,
      inputTokens: null,
      cacheReadTokens: null,
      outputTokens: null,
      totalTokens: null,
      costUsd: null,
      completeness: 'unknown',
    };
  }

  const parsedAttempts = attempts.map((attempt) => graphBuilderProviderAttemptSchema.parse(attempt));
  const completeAttemptCount = parsedAttempts.filter((attempt) => attempt.usage.completeness === 'complete').length;
  const allUnknown = parsedAttempts.every((attempt) => attempt.usage.completeness === 'unknown');

  const sumIfComplete = (select: (usage: GraphBuilderProviderUsage) => number | null): number | null => {
    const values = parsedAttempts.map((attempt) => select(attempt.usage));
    return values.every((value): value is number => value !== null)
      ? values.reduce((total, value) => total + value, 0)
      : null;
  };

  return {
    attemptCount: parsedAttempts.length,
    completeAttemptCount,
    accountingCoverage: completeAttemptCount / parsedAttempts.length,
    inputTokens: sumIfComplete((usage) => usage.inputTokens),
    cacheReadTokens: sumIfComplete((usage) => usage.cacheReadTokens ?? null),
    outputTokens: sumIfComplete((usage) => usage.outputTokens),
    totalTokens: sumIfComplete((usage) => usage.totalTokens),
    costUsd: sumIfComplete((usage) => usage.costUsd),
    completeness: completeAttemptCount === parsedAttempts.length ? 'complete' : allUnknown ? 'unknown' : 'partial',
  };
}

function deepFreeze<T>(value: T): Readonly<T> {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}
