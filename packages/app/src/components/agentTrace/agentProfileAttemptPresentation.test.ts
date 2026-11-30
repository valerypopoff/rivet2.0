import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAgentProfileAttemptInspectorRows,
  buildAgentProfileAttemptInspectorGroups,
  type AgentLLMProfileAttemptTrace,
  type NodeId,
  type ProcessId,
} from '@valerypopoff/rivet2-core';

const baseAttempt = {
  roundIndex: 0,
  profileIndex: 0,
  profileName: 'Primary route',
  nodeId: 'chat' as NodeId,
  processId: 'chat-process' as ProcessId,
  provider: 'custom',
  customProviderApi: 'responses',
  model: 'fast-provider',
} satisfies Pick<
  AgentLLMProfileAttemptTrace,
  'roundIndex' | 'profileIndex' | 'profileName' | 'nodeId' | 'processId' | 'provider' | 'customProviderApi' | 'model'
>;

test('groups profile decisions and requests under one profile and round with event-specific details', () => {
  const attempts: AgentLLMProfileAttemptTrace[] = [
    {
      ...baseAttempt,
      eventId: 'check',
      stage: 'health-gate',
      outcome: 'success',
      healthState: 'closed',
      profileHealthKey: 'profile-health-key',
    },
    { ...baseAttempt, eventId: 'request', stage: 'request', outcome: 'success', attemptIndex: 0, status: 200 },
    {
      ...baseAttempt,
      eventId: 'update',
      stage: 'health-update',
      outcome: 'success',
      healthState: 'closed',
      healthOutcome: 'healthy',
      profileHealthKey: 'profile-health-key',
    },
  ];
  const original = structuredClone(attempts);
  assert.deepEqual(buildAgentProfileAttemptInspectorGroups(attempts), [
    {
      eventId: 'check',
      profileName: 'Primary route',
      profileIndex: 0,
      provider: 'Custom Responses',
      model: 'fast-provider',
      rounds: [
        {
          eventId: 'check',
          roundIndex: 0,
          events: [
            {
              eventId: 'check',
              label: 'reliability check',
              outcome: 'success, profile available',
              tone: 'success',
              details: '',
            },
            {
              eventId: 'request',
              label: 'request',
              attemptIndex: 0,
              outcome: 'success',
              tone: 'success',
              details: 'HTTP 200',
            },
            {
              eventId: 'update',
              label: 'reliability update',
              outcome: 'recorded success, profile available',
              tone: 'success',
              details: '',
            },
          ],
        },
      ],
    },
  ]);
  assert.deepEqual(attempts, original);
});

test('keeps round changes, retries and interleaved profile invocations in their recorded order', () => {
  const request = {
    ...baseAttempt,
    stage: 'request',
    outcome: 'failure',
    attemptIndex: 0,
    status: 503,
    error: 'Provider unavailable',
  } satisfies Omit<AgentLLMProfileAttemptTrace, 'eventId'>;
  const groups = buildAgentProfileAttemptInspectorGroups([
    { ...request, eventId: 'first' },
    { ...request, eventId: 'retry', attemptIndex: 1, status: 200, outcome: 'success', error: undefined },
    { ...request, eventId: 'next-round', roundIndex: 1 },
    { ...request, eventId: 'other-invocation', processId: 'other-process' as ProcessId },
    { ...request, eventId: 'return-to-first' },
    { ...request, eventId: 'other-contract', customProviderApi: 'completions' },
    { ...request, eventId: 'next-profile', customProviderApi: 'completions', profileIndex: 1 },
  ]);
  assert.deepEqual(
    groups.map((group) => group.eventId),
    ['first', 'other-invocation', 'return-to-first', 'other-contract', 'next-profile'],
  );
  assert.deepEqual(groups[0]!.rounds.map((round) => round.roundIndex), [0, 1]);
  assert.deepEqual(groups[0]!.rounds[0]!.events, [
    {
      eventId: 'first',
      label: 'request',
      attemptIndex: 0,
      outcome: 'failure',
      tone: 'failure',
      details: 'HTTP 503',
      error: 'Provider unavailable',
    },
    {
      eventId: 'retry',
      label: 'request',
      attemptIndex: 1,
      outcome: 'success',
      tone: 'success',
      details: 'HTTP 200',
    },
  ]);
  assert.equal(groups[3]!.provider, 'Custom Completions');
});

test('classifier groups retain retries, default-name aliases and diagnostics without adding chat rounds', () => {
  const classifier = { ...baseAttempt, family: 'classifier' as const, profileName: 'Classifier Profile' };
  const groups = buildAgentProfileAttemptInspectorGroups([
    {
      ...classifier,
      eventId: 'configuration',
      stage: 'configuration',
      outcome: 'failure',
      failureKind: 'configuration',
      error: 'Original diagnostic',
    },
    {
      ...classifier,
      eventId: 'failure',
      stage: 'request',
      outcome: 'failure',
      attemptIndex: 0,
      status: 401,
      failureKind: 'authentication',
      durationMs: 250,
      error: 'Authentication failed.',
    },
    {
      ...classifier,
      eventId: 'retry',
      stage: 'request',
      outcome: 'success',
      attemptIndex: 1,
      status: 200,
      durationMs: 100,
      classifierUsage: { inputTokens: 1000, outputTokens: 8, estimatedCostUsd: 0.00004 },
    },
  ]);
  assert.equal(groups.length, 1);
  const [group] = groups;
  assert.equal(group!.profileName, 'Decision AI Profile');
  assert.equal(group!.rounds[0]!.roundIndex, undefined);
  assert.deepEqual(group!.rounds[0]!.events, [
    {
      eventId: 'configuration',
      label: 'configuration',
      outcome: 'failure',
      tone: 'failure',
      details: '',
      error: 'Original diagnostic',
    },
    {
      eventId: 'failure',
      label: 'request',
      attemptIndex: 0,
      outcome: 'failure',
      tone: 'failure',
      details: 'authentication, HTTP 401, 0.25 sec, usage not reported, cost unknown',
      error: 'Authentication failed.',
    },
    {
      eventId: 'retry',
      label: 'request',
      attemptIndex: 1,
      outcome: 'success',
      tone: 'success',
      details: 'HTTP 200, 0.10 sec, 1000 input / 8 output tokens, estimated $0.00004000',
    },
  ]);
});

test('profile outcome tones distinguish recorded health results from successful updates and neutral interruptions', () => {
  const cases: [Partial<AgentLLMProfileAttemptTrace>, 'success' | 'failure' | 'neutral'][] = [
    [{ stage: 'request', outcome: 'success' }, 'success'],
    [{ stage: 'request', outcome: 'failure' }, 'failure'],
    [{ stage: 'request', outcome: 'aborted' }, 'neutral'],
    [{ stage: 'configuration', outcome: 'skipped', skipReason: 'unreached' }, 'neutral'],
    [{ stage: 'health-gate', outcome: 'skipped', healthDisposition: 'deny' }, 'failure'],
    [{ stage: 'health-gate', outcome: 'failure', healthDisposition: 'fail-open' }, 'failure'],
    [{ stage: 'health-update', outcome: 'success', healthOutcome: 'healthy' }, 'success'],
    [{ stage: 'health-update', outcome: 'success', healthOutcome: 'unhealthy' }, 'failure'],
    [{ stage: 'health-update', outcome: 'success', healthOutcome: 'ignored' }, 'neutral'],
    [{ stage: 'health-update', outcome: 'failure', healthOutcome: 'healthy' }, 'failure'],
  ];
  for (const family of ['llm', 'classifier'] as const) {
    for (const [index, [fields, tone]] of cases.entries()) {
      const groups = buildAgentProfileAttemptInspectorGroups([
        { ...baseAttempt, eventId: `tone-${index}`, family, stage: 'request', outcome: 'success', ...fields },
      ]);
      assert.equal(groups[0]!.rounds[0]!.events[0]!.tone, tone, `${family} case ${index}`);
    }
  }
});

test('profile labels alias only exact Decision AI defaults and never mutate retained diagnostics or authored names', () => {
  for (const [family, name, expected] of [
    ['classifier', 'Classifier Profile', 'Decision AI Profile'],
    ['classifier', 'My Classifier route', 'My Classifier route'],
    ['classifier', ' Classifier Profile ', 'Classifier Profile'],
    [undefined, 'Classifier Profile', 'Classifier Profile'],
    ['llm', 'Classifier Profile', 'Classifier Profile'],
  ] as const) {
    const attempt: AgentLLMProfileAttemptTrace = {
      ...baseAttempt,
      family,
      profileName: name,
      eventId: 'name-check',
      stage: 'configuration',
      outcome: 'failure',
      error: 'Classifier Profile: original provider diagnostic',
    };
    const [row] = buildAgentProfileAttemptInspectorRows([attempt]);
    assert.equal(row!.providerAndModel, `Profile: ${expected} · Custom Responses / fast-provider`);
    assert.equal(row!.error, attempt.error);
    assert.equal(attempt.profileName, name);
  }
});

test('presents classifier response timeouts without streaming terminology', () => {
  const [row] = buildAgentProfileAttemptInspectorRows([
    {
      ...baseAttempt,
      family: 'classifier',
      provider: 'liquid',
      model: 'd1',
      customProviderApi: undefined,
      eventId: 'classifier-timeout',
      stage: 'request',
      outcome: 'failure',
      timeoutKind: 'response',
      durationMs: 500,
      error: 'Perplexity request timed out after 500 ms.',
    },
  ]);
  assert.equal(row?.providerAndModel, 'Profile: Primary route · liquid / d1');
  assert.equal(row?.context, 'request / response timed out / profile 1 / 0.50 sec');
  assert.equal(row?.error, 'Perplexity request timed out after 500 ms.');
});

test('classifier failure categories are readable without interpreting provider error strings', () => {
  const [row] = buildAgentProfileAttemptInspectorRows([
    {
      ...baseAttempt,
      family: 'classifier',
      eventId: 'parse-failure',
      stage: 'response-validation',
      outcome: 'failure',
      failureKind: 'response-parsing',
    },
  ]);
  assert.equal(row?.context, 'response parsing / failure / profile 1');
});

test('unreached candidates are not presented as suspended profiles', () => {
  const [row] = buildAgentProfileAttemptInspectorRows([
    {
      ...baseAttempt,
      family: 'classifier',
      eventId: 'unreached',
      stage: 'configuration',
      outcome: 'skipped',
      skipReason: 'unreached',
    },
  ]);
  assert.equal(row?.context, 'configuration / not reached / profile 1');
});

test('classifier receipts preserve failed usage and explicitly identify unpriced costs', () => {
  const attempts = [0.00004, undefined].map((estimatedCostUsd, index) => ({
    ...baseAttempt,
    family: 'classifier' as const,
    eventId: `receipt-${index}`,
    stage: 'response-validation' as const,
    outcome: 'failure' as const,
    failureKind: 'response-validation' as const,
    attemptIndex: 0,
    classifierUsage: {
      inputTokens: 1000,
      outputTokens: 0,
      ...(estimatedCostUsd == null ? {} : { estimatedCostUsd }),
    },
  }));
  const rows = buildAgentProfileAttemptInspectorRows(attempts);
  assert.match(rows[0]!.context, /1000 input \/ 0 output tokens \/ estimated \$0\.00004000$/);
  assert.match(rows[1]!.context, /1000 input \/ 0 output tokens \/ cost unknown$/);
});

test('physical classifier requests identify unavailable timing, usage and cost without inventing health receipts', () => {
  const rows = buildAgentProfileAttemptInspectorRows([
    {
      ...baseAttempt,
      family: 'classifier',
      eventId: 'no-receipt',
      stage: 'request',
      outcome: 'failure',
      attemptIndex: 0,
    },
    {
      ...baseAttempt,
      family: 'classifier',
      eventId: 'gate',
      stage: 'health-gate',
      outcome: 'skipped',
      healthDisposition: 'deny',
    },
  ]);
  assert.match(rows[0]!.context, /usage not reported \/ cost unknown$/);
  assert.match(rows[0]!.context, /duration unavailable/);
  assert.doesNotMatch(rows[1]!.context, /usage|cost/);
});

test('presents suspension skips, reliability-service decisions, and timeout failures for Response Inspector', () => {
  const rows = buildAgentProfileAttemptInspectorRows([
    {
      ...baseAttempt,
      eventId: 'open-gate',
      stage: 'health-gate',
      outcome: 'skipped',
      healthState: 'open',
      healthDisposition: 'deny',
    },
    {
      ...baseAttempt,
      eventId: 'store-fail-open',
      stage: 'health-gate',
      outcome: 'failure',
      healthDisposition: 'fail-open',
      error: 'Health store unavailable',
    },
    {
      ...baseAttempt,
      eventId: 'first-output-timeout',
      stage: 'request',
      outcome: 'failure',
      timeoutKind: 'first-output',
    },
  ]);

  assert.deepEqual(rows, [
    {
      eventId: 'open-gate',
      providerAndModel: 'Profile: Primary route · Custom Responses / fast-provider',
      context: 'reliability check / profile suspended; skipped / profile 1 / round 1',
    },
    {
      eventId: 'store-fail-open',
      providerAndModel: 'Profile: Primary route · Custom Responses / fast-provider',
      context: 'reliability check / reliability service unavailable; profile request continued / profile 1 / round 1',
      error: 'Health store unavailable',
    },
    {
      eventId: 'first-output-timeout',
      providerAndModel: 'Profile: Primary route · Custom Responses / fast-provider',
      context: 'request / first output timed out / profile 1 / round 1',
    },
  ]);
});
