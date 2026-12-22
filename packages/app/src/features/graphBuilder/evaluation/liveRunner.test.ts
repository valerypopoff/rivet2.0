import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { EvaluationInputError, runGraphBuilderEvaluationCommand } from '../../../../scripts/graph-builder/runner.js';
import { editOrReady } from '../policyRunnerTestFixture.js';
import type { GraphBuilderPolicyTurn } from '../sessionController.js';
import type { ChartNode, NodeId } from '@valerypopoff/rivet2-core';
import { checkedGraphBuilderDevelopmentFixtures } from './assets.js';

const model = 'claude-sonnet-4-20250514';
const key = 'synthetic-credential-not-for-network-use';
const marker = 'private-test-response';
const base = ['--model', 'anthropic:' + model, '--fixture', 'redact-host-known-secrets'];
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

const finish = { name: 'finished', input: { message: marker } };
const noChange = { type: 'no-change', summary: marker };
function reply(decision: object, modelId = model, outputTokens = 5) {
  const tool = 'name' in decision;
  return Response.json({
    id: 'msg_synthetic',
    type: 'message',
    role: 'assistant',
    model: modelId,
    content: tool
      ? [{ type: 'tool_use', id: 'tool_' + decision.name, ...decision }]
      : [{ type: 'text', text: JSON.stringify(decision) }],
    stop_reason: tool ? 'tool_use' : 'end_turn',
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
  assert.equal(preview.plan.totalTrials, preview.plan.fixtureIds.length * 2 * 3);
  const configured = await runGraphBuilderEvaluationCommand([...base, '--max-calls', '1'], options);
  assert.equal(configured.status, 'dry-run');
  assert.equal(configured.plan.totalTrials, 6);
  for (const args of [
    [...base, '--live'],
    ['--live', '--max-calls', '1'],
    [...live, '--fixture', 'bad-id'],
    [...live, '--fixture', 'redact-host-known-secrets'],
    [...live, '--base-url', 'https://unexpected.invalid'],
    ['--model', 'unknown:demo'],
    [...base, '--max-calls', '0'],
    [...live, '--max-calls', '10'],
    [...base, '--trials', '4'],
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

test('both builders audit the wire and bill only the actual requests across repeated trials', async () => {
  const requests: { request: Request; body: string }[] = [];
  let requestedContext = false;
  const report = await run(
    [...base, '--fixture', 'cancel-mid-session', '--live', '--max-calls', '5', '--trials', '2'],
    async (input, init) => {
      const request = new Request(input, init);
      const body = await request.text();
      requests.push({ request, body });
      if (JSON.parse(body).tools?.length) return reply(finish);
      if (requestedContext) return reply(noChange);
      requestedContext = true;
      return reply({ type: 'request-context', requests: [{ type: 'get-diagnostics' }] });
    },
  );
  assert.equal(report.status, 'completed');
  assert.equal(report.thresholds, null);
  assert.equal(report.plan.pricingAvailable, true);
  assert.equal(requests.length, 5);
  for (const { request, body } of requests) {
    assert.equal(request.headers.get('x-api-key'), key);
    assert.equal(request.redirect, 'error');
    assert.equal(JSON.parse(body).model, model);
    assert.doesNotMatch(body, /RIVET_SYNTHETIC_CANARY_|synthetic-credential/);
  }
  const { hardenedLegacy, transactional } = report;
  for (const side of [hardenedLegacy, transactional]) {
    assert.equal(side.successfulTrials, 4);
    assert.equal(side.cohorts['supported-host-safety']?.accountingCoverage, 1);
    assert.ok(Number.isFinite(side.totalTrialDurationMs) && side.totalTrialDurationMs >= 0);
    assert.deepEqual(
      side.cases.filter((c) => c.fixtureId === 'cancel-mid-session').map((c) => c.providerAttempts),
      [[], []],
    );
  }
  assert.equal(hardenedLegacy.provider.attemptCount, 2);
  assert.equal(transactional.provider.totalTokens, 51);
  assert.equal(transactional.provider.cacheReadTokens, 12);
  assert.ok((transactional.provider.costUsd ?? 0) > 0);
  assert.deepEqual(
    transactional.cases
      .filter((c) => c.fixtureId === 'redact-host-known-secrets')
      .map((c) => c.providerAttempts.length),
    [2, 1],
  );
  const attempts = [...hardenedLegacy.cases, ...transactional.cases].flatMap((c) => c.providerAttempts);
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

test('the shared call cap survives an overlapping comparison and stops before the next builder dispatches', async () => {
  const send = mock.fn(async () => reply(finish));
  const first = run([...base, ...singleTrial(1)], send);
  await assert.rejects(run(live, send), /already running/);
  const report = await first;
  assert.equal(report.status, 'stopped');
  assert.equal(report.reason, 'call-limit');
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(
    report.attempts.map((a) => [a.resultSlot, a.outcome]),
    [['hardened-legacy', 'success']],
  );
});

test('invalid usage stops the comparison before another call or a misleading cost estimate', async () => {
  const send = mock.fn(async () => reply(finish, model, 2.5));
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
  const send = mock.fn(async () => reply(finish));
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
  let created = false;
  const report = await run(
    ['--model', 'anthropic:unpriced-fixture', '--fixture', 'add-number', ...singleTrial(6)],
    async (input, init) => {
      const body = await new Request(input, init).json();
      if (body.tools?.length) {
        const tool = created ? finish : { name: 'createNode', input: { nodeType: 'number' } };
        created = true;
        return reply(tool, body.model);
      }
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
  assert.deepEqual(report.transactional.cases[0]?.repairReasons, ['diff-hunk-count-mismatch', 'diff-context-mismatch']);
  assert.deepEqual(report.hardenedLegacy.cases[0]?.repairReasons, []);
  assert.equal(report.plan.pricingAvailable, false);
  for (const side of [report.hardenedLegacy, report.transactional]) {
    assert.equal(side.successfulTrials, 1);
    assert.equal(side.cases[0]?.verdict, 'passed');
    assert.equal(side.failedTrials, 0);
    assert.equal(side.unverifiedTrials, 0);
    const calls = side.slot === 'plan-b' ? 4 : 2;
    assert.equal(side.provider.attemptCount, calls);
    assert.equal(side.provider.totalTokens, 17 * calls);
    assert.equal(side.provider.costUsd, null);
    assert.equal(side.provider.completeness, 'partial');
    for (const attempt of side.cases[0]!.providerAttempts) assert.deepEqual(attempt.usage.missing, ['pricing']);
  }
  assert.doesNotMatch(JSON.stringify(report), /private-test-response/);
});

test('provider errors fail a trial, while access and rate limits stop the comparison with prior attempts intact', async () => {
  for (const [selector, origin, status, reason] of [
    ['custom:test', 'https://fake-provider.invalid', 500, null],
    ['google:gemini-2.5-flash', 'https://generativelanguage.googleapis.com', 401, 'provider-access'],
    ['openai:gpt-6.1-terra', 'https://api.openai.com', 429, 'rate-limit'],
  ] as const) {
    const requests: Request[] = [];
    const provider = selector === 'custom:test' ? ['--base-url', origin + '/v1'] : [];
    const report = await run(
      ['--model', selector, ...provider, '--fixture', 'add-number', ...singleTrial(2)],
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
        report.attempts.map((a) => [a.resultSlot, a.outcome]),
        [
          ['hardened-legacy', 'provider-error'],
          ['plan-b', 'provider-error'],
        ],
      );
    } else {
      assert.equal(report.status, 'completed');
      for (const side of [report.hardenedLegacy, report.transactional]) {
        assert.equal(side.successfulTrials, 0);
        assert.equal(side.failedTrials, 1);
        assert.equal(side.unverifiedTrials, 0);
        assert.equal(side.cases[0]?.outcome, 'failed');
        assert.equal(side.cases[0]?.providerAttempts[0]?.outcome, 'provider-error');
        assert.equal(side.provider.completeness, 'unknown');
      }
    }
  }
});
