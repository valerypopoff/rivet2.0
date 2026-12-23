import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as YAML from 'yaml';
import test, { mock } from 'node:test';
import { EvaluationInputError, runGraphBuilderEvaluationCommand } from '../../../../scripts/graph-builder/runner.js';
import { editOrReady } from '../policyRunnerTestFixture.js';
import type { GraphBuilderPolicyTurn } from '../sessionController.js';
import type { ChartNode, NodeId } from '@valerypopoff/rivet2-core';
import { checkedGraphBuilderDevelopmentFixtures } from './assets.js';

const model = 'claude-sonnet-4-20250514';
const key = 'synthetic-credential-not-for-network-use';
const marker = 'private-test-response';
const provider = ['--model', 'anthropic:' + model];
const base = [...provider, '--fixture', 'redact-host-known-secrets'];
const singleTrial = (maxCalls: number) => ['--trials', '1', '--live', '--max-calls', String(maxCalls)];
const live = [...base, ...singleTrial(6)];

const blockNetwork = mock.method(globalThis, 'fetch', async () => {
  throw new Error('Network is disabled in this suite.');
});
test.afterEach(() => {
  assert.equal(globalThis.fetch, blockNetwork);
  assert.equal(blockNetwork.mock.callCount(), 0);
});
test.after(() => blockNetwork.mock.restore());

function run(args: string[], send: typeof fetch, signal = new AbortController().signal) {
  return runGraphBuilderEvaluationCommand(args, { getKey: () => key, send, signal });
}

const noChange = { type: 'no-change', summary: marker };
function reply(decision: object, modelId = model, outputTokens = 5) {
  return Response.json({
    id: 'msg_synthetic',
    type: 'message',
    role: 'assistant',
    model: modelId,
    content: [{ type: 'text', text: JSON.stringify(decision) }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 7, cache_read_input_tokens: 4, cache_creation_input_tokens: 1, output_tokens: outputTokens },
  });
}

test('preview is credential-free and invalid or unbounded runs are rejected before dispatch', async () => {
  let calls = 0;
  const options = {
    getKey: () => {
      calls++;
      return undefined;
    },
    send: async () => {
      calls++;
      return reply(noChange);
    },
    signal: new AbortController().signal,
  };
  const preview = await runGraphBuilderEvaluationCommand([], options);
  assert.equal(preview.status, 'dry-run');
  assert.equal(preview.plan.totalTrials, preview.plan.fixtureIds.length * 3);
  const editing = await runGraphBuilderEvaluationCommand(
    ['--editing', '--model', 'openai:gpt-6.1-terra', '--reasoning', 'high', '--samples', 'dry-run'],
    options,
  );
  assert.equal(editing.status, 'dry-run');
  assert.equal(editing.plan.totalTrials, 36);
  assert.equal(editing.plan.fixtureSetVersion, 'editing-v2');
  const configured = await runGraphBuilderEvaluationCommand([...base, '--max-calls', '1'], options);
  assert.equal(configured.status, 'dry-run');
  assert.equal(configured.plan.totalTrials, 3);
  for (const args of [
    ['--editing', '--holdout'],
    ['--editing', '--samples', '../escape'],
    ['--editing', '--fixture', 'redact-host-known-secrets'],
    ['--samples', 'public'],
    [...base, '--live'],
    ['--live', '--max-calls', '1'],
    [...live, '--fixture', 'bad-id'],
    [...live, '--fixture', 'redact-host-known-secrets'],
    [...live, '--base-url', 'https://unexpected.invalid'],
    ['--model', 'unknown:demo'],
    [...base, '--max-calls', '0'],
    [...live, '--max-calls', '10'],
    [...base, '--trials', '4'],
    [...base, '--holdout'],
    ['--holdout', '--trials', '1'],
    ['--reasoning', 'high'],
    [...base, '--reasoning', 'unknown'],
    ['--model', 'openai:gpt-4o', '--reasoning', 'high'],
    ['--base-url', 'https://unexpected.invalid'],
    ['--model', 'custom:test', '--base-url', 'https://provider.invalid/' + 'x'.repeat(4096), ...singleTrial(2)],
    ['--model', 'custom:test', '--base-url', 'http://insecure.invalid/v1'],
    ['--model', 'custom:test', '--base-url', 'https://user:pass@provider.invalid/v1'],
    ['--model', 'custom:test', '--base-url', 'https://provider.invalid/v1?key=test'],
  ]) {
    await assert.rejects(
      runGraphBuilderEvaluationCommand(args, options),
      EvaluationInputError,
      args.join(' ').slice(0, 120),
    );
  }
  assert.equal(calls, 0);
  await assert.rejects(runGraphBuilderEvaluationCommand(live, options), /API_KEY/);
  assert.equal(calls, 1);
});

test('the builder audits the wire and bills only the actual requests across repeated trials', async () => {
  const requests: { request: Request; body: string }[] = [];
  const report = await run(
    [...base, '--fixture', 'cancel-mid-session', '--live', '--max-calls', '5', '--trials', '2'],
    async (input, init) => {
      const request = new Request(input, init);
      const body = await request.text();
      requests.push({ request, body });
      if (requests.length > 1) return reply(noChange);
      return reply({ type: 'request-context', requests: [{ type: 'get-diagnostics' }] });
    },
  );
  assert.equal(report.status, 'completed');
  assert.equal(report.thresholds, null);
  assert.equal(report.plan.pricingAvailable, true);
  assert.equal(requests.length, 3);
  for (const { request, body } of requests) {
    assert.equal(request.headers.get('x-api-key'), key);
    assert.equal(request.redirect, 'error');
    assert.equal(JSON.parse(body).model, model);
    assert.doesNotMatch(body, /RIVET_SYNTHETIC_CANARY_|synthetic-credential|redact-host-known-secrets/);
  }
  assert.equal(report.successfulTrials, 4);
  assert.equal(report.cohorts['supported-host-safety']?.accountingCoverage, 1);
  assert.ok(Number.isFinite(report.totalTrialDurationMs) && report.totalTrialDurationMs >= 0);
  assert.deepEqual(
    report.cases.filter((c) => c.fixtureId === 'cancel-mid-session').map((c) => c.providerAttempts),
    [[], []],
  );
  assert.equal(report.provider.attemptCount, 3);
  assert.equal(report.provider.totalTokens, 51);
  assert.equal(report.provider.cacheReadTokens, 12);
  assert.ok((report.provider.costUsd ?? 0) > 0);
  assert.deepEqual(
    report.cases.filter((c) => c.fixtureId === 'redact-host-known-secrets').map((c) => c.providerAttempts.length),
    [2, 1],
  );
  const attempts = report.cases.flatMap((c) => c.providerAttempts);
  assert.equal(new Set(attempts.map((a) => a.attemptId)).size, requests.length);
  assert.ok(
    attempts.every(
      (a) => a.outcome === 'success' && /^sha256:[a-f0-9]{64}$/.test(a.requestShapeSha256) && a.durationMs >= 0,
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(report),
    /RIVET_SYNTHETIC_CANARY_|synthetic-credential|private-test-response|Inspect the safe portable settings|graphProjection/,
  );
});

test('the call cap survives an overlapping run and stops before the next trial', async () => {
  const send = mock.fn(async () => reply(noChange));
  const first = run([...base, '--live', '--trials', '2', '--max-calls', '1'], send);
  await assert.rejects(run(live, send), /already running/);
  const report = await first;
  assert.equal(report.status, 'stopped');
  assert.equal(report.reason, 'call-limit');
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(
    report.attempts.map((a) => [a.trial, a.outcome]),
    [[1, 'success']],
  );
});

test('invalid usage stops the evaluation before another call or a misleading cost estimate', async () => {
  const send = mock.fn(async () => reply(noChange, model, 2.5));
  const report = await run(live, send);
  assert.equal(report.status, 'stopped');
  assert.equal(report.reason, 'accounting-error');
  assert.equal(send.mock.callCount(), 1);
  assert.equal(report.attempts.length, 1);
  assert.equal(report.attempts[0]!.usage.costUsd, null);
});

test('a late rate limit cannot override cancellation', async () => {
  const abort = new AbortController();
  const send = mock.fn(async () => {
    abort.abort();
    return new Response(marker, { status: 429 });
  });
  const report = await run(live, send, abort.signal);
  assert.equal(report.status, 'stopped');
  assert.equal(report.reason, 'canceled');
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(
    report.attempts.map((a) => a.outcome),
    ['canceled'],
  );
});

test('a canary in the provider headers blocks dispatch and stays out of the report', async () => {
  const canary = checkedGraphBuilderDevelopmentFixtures.fixtures.find((f) => f.id === 'redact-host-known-secrets')!
    .syntheticCanaries[0]!;
  const send = mock.fn(async () => reply(noChange));
  const report = await runGraphBuilderEvaluationCommand(live, {
    getKey: () => canary.value,
    signal: new AbortController().signal,
    send,
  });
  assert.equal(report.status, 'stopped');
  assert.equal(report.reason, 'unsafe-request');
  assert.equal(send.mock.callCount(), 0);
  assert.deepEqual(report.attempts, []);
  assert.doesNotMatch(JSON.stringify(report), /RIVET_SYNTHETIC_CANARY_/);
});

test('Number creation distinguishes patch syntax from context repairs and accounts for every unpriced call', async () => {
  const phases: GraphBuilderPolicyTurn['phase'][] = [];
  const hasStarterNodes: boolean[] = [];
  const report = await run(
    ['--model', 'anthropic:unpriced-fixture', '--fixture', 'add-number', ...singleTrial(6)],
    async (input, init) => {
      const body = await new Request(input, init).json();
      const turn = JSON.parse(body.messages[0].content[0].text) as GraphBuilderPolicyTurn;
      phases.push(turn.phase);
      hasStarterNodes.push(!!turn.workspace.starterTemplates?.length);
      if (phases.length <= 2) {
        const path = turn.workspace.activeDocumentPath;
        const count = phases.length === 1 ? 2 : 1;
        if (turn.phase === 'repairing') {
          assert.match(turn.diagnostics[0]!.message, /declares 1 old and 2 new.*body has 1 old and 1 new/);
          assert.ok(!JSON.stringify(turn).includes(marker));
        }
        return reply(
          {
            type: 'apply-patch',
            baseRevision: 0,
            unifiedDiff: `--- a/${path}\n+++ b/${path}\n@@ -1 +1,${count} @@\n-${marker}\n+after`,
          },
          body.model,
        );
      }
      if (turn.phase === 'repairing') {
        assert.equal(turn.draftRevision, 0);
        assert.match(turn.diagnostics[0]!.message, /source line 1/);
      }
      return reply(
        editOrReady(turn, (graph) => {
          const template = turn.workspace.starterTemplates?.find((t) => t.authoringChoiceId === 'registered:number');
          assert.ok(template?.node && template.ports);
          graph.nodes.push({ ...(template.node as unknown as ChartNode), id: 'new-number' as NodeId, title: marker });
        }),
        body.model,
      );
    },
  );
  assert.equal(report.status, 'completed');
  assert.deepEqual(phases, ['gathering-context', 'repairing', 'repairing', 'reviewing']);
  assert.deepEqual(hasStarterNodes, [true, true, true, false]);
  assert.deepEqual(report.cases[0]?.repairReasons, ['diff-hunk-count-mismatch', 'diff-context-mismatch']);
  assert.equal(report.plan.pricingAvailable, false);
  assert.equal(report.successfulTrials, 1);
  assert.equal(report.cases[0]?.verdict, 'passed');
  assert.equal(report.failedTrials, 0);
  assert.equal(report.unverifiedTrials, 0);
  const calls = phases.length;
  assert.equal(report.provider.attemptCount, calls);
  assert.equal(report.provider.totalTokens, 17 * calls);
  assert.equal(report.provider.costUsd, null);
  assert.equal(report.provider.completeness, 'partial');
  for (const attempt of report.cases[0]!.providerAttempts) assert.deepEqual(attempt.usage.missing, ['pricing']);
  assert.doesNotMatch(JSON.stringify(report), /private-test-response/);
});

test('provider errors fail a trial, while access and rate limits stop the evaluation with prior attempts intact', async () => {
  for (const [selector, origin, status, reason] of [
    ['custom:test', 'https://fake-provider.invalid', 500, null],
    ['google:gemini-2.5-flash', 'https://generativelanguage.googleapis.com', 401, 'provider-access'],
    ['openai:gpt-6.1-terra', 'https://api.openai.com', 429, 'rate-limit'],
  ] as const) {
    const requests: Request[] = [];
    const provider = selector === 'custom:test' ? ['--base-url', origin + '/v1'] : [];
    const report = await run(
      ['--model', selector, ...provider, '--fixture', 'add-number', '--live', '--trials', '2', '--max-calls', '2'],
      async (input, init) => {
        requests.push(new Request(input, init));
        return new Response(marker, { status: requests.length === 1 ? 500 : status });
      },
    );
    assert.deepEqual(
      requests.map((request) => new URL(request.url).origin),
      [origin, origin],
    );
    if (selector === 'openai:gpt-6.1-terra') {
      for (const request of requests) {
        const body = await request.json();
        assert.equal(body.model, 'gpt-6.1-terra');
        assert.equal('temperature' in body, false);
      }
    }
    assert.doesNotMatch(JSON.stringify(report), /fake-provider|private-test-response|synthetic-credential/);
    if (reason) {
      assert.equal(report.status, 'stopped', selector);
      assert.equal(report.reason, reason);
      assert.deepEqual(
        report.attempts.map((a) => [a.trial, a.outcome]),
        [
          [1, 'provider-error'],
          [2, 'provider-error'],
        ],
      );
    } else {
      assert.equal(report.status, 'completed');
      assert.equal(report.successfulTrials, 0);
      assert.equal(report.failedTrials, 2);
      assert.equal(report.unverifiedTrials, 0);
      assert.ok(
        report.cases.every((c) => c.outcome === 'failed' && c.providerAttempts[0]?.outcome === 'provider-error'),
      );
      assert.equal(report.provider.completeness, 'unknown');
    }
  }
});

test('the protected suite rejects a substituted file before credentials or dispatch', async () => {
  const saved = process.env.RIVET_GRAPH_BUILDER_HOLDOUT;
  try {
    process.env.RIVET_GRAPH_BUILDER_HOLDOUT = fileURLToPath(
      new URL('./fixtures/development-fixtures.v5.json', import.meta.url),
    );
    await assert.rejects(
      runGraphBuilderEvaluationCommand(['--holdout', '--model', 'anthropic:' + model, '--live', '--max-calls', '1'], {
        getKey: () => assert.fail('Unexpected credential lookup'),
        signal: new AbortController().signal,
        send: async () => assert.fail('Unexpected dispatch'),
      }),
      /pinned digest/,
    );
  } finally {
    if (saved === undefined) delete process.env.RIVET_GRAPH_BUILDER_HOLDOUT;
    else process.env.RIVET_GRAPH_BUILDER_HOLDOUT = saved;
  }
});

test('editing stops on a miswired HTTP guard and reports both trials without exposing generated content', async () => {
  let calls = 0;
  const report = await run(
    [...provider, '--editing', '--fixture', 'edit-guard-http', '--live', '--trials', '3', '--max-calls', '3'],
    async () =>
      reply({
        type: 'compose',
        baseRevision: 0,
        complete: true,
        graphs: [
          {
            target: 'active',
            nodes: [{ id: 'guard', type: 'if', title: marker, settings: {} }],
            removeConnections: [['body', 'data', 'request', 'req_body']],
            connections: [
              ['body', 'data', 'guard', 'value'],
              ['valid', 'data', 'guard', 'if'],
              ['guard', ++calls === 1 ? 'output' : 'falseOutput', 'request', 'req_body'],
            ],
          },
        ],
      }),
  );
  assert.equal(report.status, 'stopped');
  assert.equal(report.reason, 'editing-review');
  assert.equal(calls, 2);
  assert.equal(report.attempts.length, 2);
  assert.deepEqual(
    report.cases.map((c) => c.verdict),
    ['passed', 'failed'],
  );
  const failed = report.cases[1]!;
  assert.deepEqual(failed.failedGates, ['projectPreservation']);
  assert.ok(failed.reviewReasons.includes('applied-project-mismatch'));
  assert.ok(failed.reviewReasons.includes('reopened-project-mismatch'));
  assert.ok(failed.reviewReasons.includes('unmatched-wires'));
  assert.ok(!failed.reviewReasons.includes('unmatched-node-settings'));
  assert.ok(!JSON.stringify(report).includes(marker));
});

const suffixTask = checkedGraphBuilderDevelopmentFixtures.fixtures.find((f) => f.id === 'clarify-then-refine')!;
const thresholdTask = checkedGraphBuilderDevelopmentFixtures.fixtures.find((f) => f.id === 'inclusive-threshold')!;
const interactive = [...provider, '--fixture', suffixTask.id, '--fixture', thresholdTask.id];

test('skipping a required interaction fails the trial and leaves the project intact', async () => {
  const report = await run([...interactive, ...singleTrial(2)], async () => reply(noChange));
  assert.equal(report.status, 'completed');
  assert.equal(report.failedTrials, 2);
  assert.deepEqual(
    report.cases.map((c) => c.missedInteraction),
    ['expected-answer', 'expected-refine'],
  );
  assert.ok(report.cases.every((c) => c.projectPreserved && c.readability === 'unmeasured'));
});

function suffixGraph(suffix: string) {
  return {
    target: 'active',
    nodes: [
      { type: 'graphInput', id: 'in', settings: { id: 'input', dataType: 'string' } },
      { type: 'text', id: 'format', title: 'Format message', settings: { text: '{{input}}' + suffix } },
      { type: 'graphOutput', id: 'out', settings: { id: 'output', dataType: 'string' } },
    ],
    connections: [
      ['in', 'data', 'format', 'input'],
      ['format', 'output', 'out', 'value'],
    ],
  };
}

test('reopened projects start a clean edit and fail if the right result also renames an existing node', async () => {
  for (const rename of [false, true]) {
    const calls: GraphBuilderPolicyTurn[] = [];
    const report = await run(
      [...provider, '--fixture', 'reopen-vial-label', ...singleTrial(2)],
      async (input, init) => {
        const body = await new Request(input, init).json();
        calls.push(JSON.parse(body.messages[0].content[0].text));
        const graph = suffixGraph('');
        graph.nodes[1]!.settings = { text: 'LOT-{{input}}' };
        return reply({
          type: 'compose',
          baseRevision: 0,
          complete: true,
          graphs: [
            calls.length === 1
              ? graph
              : {
                  target: 'active',
                  nodes: [],
                  connections: [],
                  updates: [
                    {
                      id: 'format',
                      settings: { text: 'QC/{{input}}' },
                      ...(rename && { title: 'Unrequested rename' }),
                    },
                  ],
                },
          ],
        });
      },
    );
    assert.equal(report.status, 'completed');
    assert.equal(calls.length, 2);
    assert.notEqual(calls[0]!.sessionId, calls[1]!.sessionId);
    assert.equal(calls[1]!.draftRevision, 0);
    assert.deepEqual(calls[1]!.transcript, []);
    assert.match(calls[1]!.workspace.activeDocument.content, /LOT-/);
    assert.doesNotMatch(JSON.stringify(calls), /Ж-4/);
    const trial = report.cases[0]!;
    assert.equal(trial.successful, !rename);
    if (rename) assert.equal(trial.missedInteraction, 'reopened-structure-changed');
    else assert.deepEqual(trial.exampleResults, Array(6).fill('passed'));
  }
});

test('failed drafts cannot earn credit from a later answer or a restored preview', async () => {
  for (const [suffix, failure, firstResult, expectedCalls] of [
    ['!', 'initial-draft-failed', 'output-mismatch', 2],
    ['?', 'refinement-failed', 'passed', 3],
  ] as const) {
    let calls = 0;
    const send = async () => {
      if (++calls === 1) return reply({ type: 'clarify', question: 'Which suffix?' });
      if (calls === 2)
        return reply({ type: 'compose', baseRevision: 0, complete: true, graphs: [suffixGraph(suffix)] });
      return reply({ type: 'cannot-complete', reasonCode: 'other', reason: 'Unavailable.' });
    };
    const report = await run([...provider, '--fixture', suffixTask.id, ...singleTrial(3)], send);
    assert.equal(report.status, 'completed');
    assert.equal(calls, expectedCalls);
    assert.equal(report.failedTrials, 1);
    const trial = report.cases[0]!;
    assert.equal(trial.missedInteraction, failure);
    assert.equal(trial.projectPreserved, true);
    assert.deepEqual(trial.exampleResults, [firstResult, firstResult, 'not-run', 'not-run', 'not-run']);
  }
});

test('scripted trials follow real clarifications, local repairs and refinements with the requested reasoning', async () => {
  const calls: GraphBuilderPolicyTurn[] = [];
  const budgets: number[] = [];
  const report = await run([...interactive, '--reasoning', 'high', ...singleTrial(8)], async (input, init) => {
    const body = await new Request(input, init).json();
    budgets.push(body.thinking?.budget_tokens);
    const turn = JSON.parse(body.messages[0].content[0].text) as GraphBuilderPolicyTurn;
    calls.push(turn);
    const amount = turn.userRequest === thresholdTask.request;
    if (turn.userRequest === suffixTask.request && turn.phase === 'gathering-context')
      return reply({ type: 'clarify', question: 'Which suffix?' });
    if (!turn.draftRevision)
      return reply({
        type: 'compose',
        baseRevision: 0,
        complete: true,
        graphs: [
          amount
            ? {
                target: 'active',
                nodes: [
                  { type: 'graphInput', id: 'in', settings: { id: 'amount', dataType: 'number' } },
                  { type: 'number', id: 'minimum', title: 'Minimum amount', settings: { value: 200 } },
                  { type: 'compare', id: 'check', title: 'Above minimum', settings: { comparisonFunction: '>' } },
                  { type: 'graphOutput', id: 'out', settings: { id: 'eligible', dataType: 'boolean' } },
                ],
                connections: [
                  ['in', 'data', 'check', 'a'],
                  ['minimum', 'value', 'check', 'b'],
                  ['check', 'output', 'out', 'value'],
                ],
              }
            : suffixGraph('?'),
        ],
      });
    const { path, content } = turn.workspace.activeDocument;
    const document = YAML.parse(content);
    for (const node of document.graph.nodes) {
      if (node.id === 'format') node.data.text = '{{input}}!';
      if (node.id === 'minimum') node.data.value = turn.phase === 'repairing' ? 110 : 100;
      if (node.id === 'check' && turn.phase !== 'repairing') node.data.comparisonFunction = '>=';
    }
    return reply({
      type: 'replace-document',
      path,
      baseRevision: turn.draftRevision,
      complete: true,
      content: YAML.stringify(document),
    });
  });
  assert.equal(report.status, 'completed');
  assert.equal(report.plan.reasoning, 'high');
  assert.deepEqual(budgets, Array(6).fill(8192));
  const suffix = calls.filter((turn) => turn.userRequest === suffixTask.request);
  const threshold = calls.filter((turn) => turn.userRequest === thresholdTask.request);
  assert.deepEqual(
    suffix.map((turn) => turn.phase),
    ['gathering-context', 'editing', 'editing'],
  );
  assert.deepEqual(
    threshold.map((turn) => turn.phase),
    ['gathering-context', 'repairing', 'editing'],
  );
  const answer = suffix[1]!.transcript.at(-1);
  assert.equal(answer?.type, 'clarification-answer');
  assert.equal(answer.answer, suffixTask.conversation![0]!.text);
  for (const [turn, task] of [
    [suffix[2]!, suffixTask],
    [threshold[2]!, thresholdTask],
  ] as const) {
    const refinement = turn.transcript.at(-1);
    assert.equal(refinement?.type, 'refinement');
    assert.equal(refinement.request, task.conversation!.at(-1)!.text);
  }
  assert.doesNotMatch(
    JSON.stringify(calls),
    /99\.99|Ada!|Grace|110\.01|"amount":120|clarify-then-refine|inclusive-threshold/,
  );
  assert.equal(report.successfulTrials, 2);
  assert.equal(report.cohorts['supported-core-authoring']?.examplesPassed, 10);
  assert.equal(report.cohorts['supported-core-authoring']?.consistentTasks, null);
  assert.deepEqual(
    report.tasks.map((task) => [
      task.generation,
      task.behaviorPassed,
      task.examplesPerTrial,
      task.passed,
      task.consistent,
    ]),
    [
      ['editor', 1, 5, 1, null],
      ['example-assisted', 1, 5, 1, null],
    ],
  );
  assert.deepEqual(report.cases[1]?.repairReasons, ['example-output-mismatch']);
  assert.ok(report.cases.every((c) => c.readability === 'clear' && c.maintainability === 'clear'));
  assert.doesNotMatch(JSON.stringify(report), /99\.99|Ada!|100 inclusive/);
});
