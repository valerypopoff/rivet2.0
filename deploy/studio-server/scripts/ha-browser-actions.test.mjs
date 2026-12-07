import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertHaBrowserOwners,
  checkHaBrowserAction,
  bindHaBrowserDeadline,
  settleHaProbeResources,
} from './lib/ha-browser-actions.mjs';
import { withManagedGateSignal } from './lib/managed-gate-command.mjs';
import {
  needsLegacyHaBrowserReload,
  assertHaBrowserContinuity,
  LEGACY_IDLE_OWNER_MANIFEST,
} from './lib/ha-browser-compatibility.mjs';
import { assertCiBrowserExecution } from './lib/ci-retained-validation.mjs';
import { focusedBrowserFixture, legacyReloadBrowserFixture } from './test-fixtures/ci-retained-validation.mjs';
import { HaReleaseGate, runHaProofScenario, runHaReleaseRollout } from './kubernetes-ha-release-gate.mjs';
import { ProviderHaReleaseGate } from './kubernetes-ha-provider-gate.mjs';
import {
  startHaBrowserProbe,
  openHaBrowserSession,
  haBrowserReleaseIdentity,
  waitForHaFrontendReplacement,
} from './lib/ha-browser-probe.mjs';
import { stagingReleasePair } from './test-fixtures/release-pair.mjs';
import { getStudioServerReleaseManifestDigest } from './lib/studio-server-release-manifest.mjs';
import { RuntimeControlLocalGate } from './kubernetes-runtime-control-local.mjs';
import { CiRetainedKindGate } from './ci-retained-lifecycle.mjs';
import { ReusableProviderGate } from './qualification/provider-gate.mjs';

test('paused browser proof waits for actual old web and proxy UID removal, not readiness withdrawal', async () => {
  const pod = (uid, component, extra = {}) => ({
    metadata: { uid, labels: { 'app.kubernetes.io/component': component }, ...extra },
  });
  const before = [pod('old-web', 'web'), pod('old-proxy', 'proxy'), pod('unchanged-owner', 'backend')];
  const snapshots = [
    before,
    [pod('old-proxy', 'proxy', { deletionTimestamp: '2026-10-17T12:00:00Z' })],
    [pod('new-web', 'web'), pod('new-proxy', 'proxy'), before[2]],
  ];
  let reads = 0,
    waits = 0;
  const gate = {
    config: { namespace: 'rivet-staging-proof', release: 'rivet-staging-proof' },
    kubectl: async (args) => {
      assert.deepEqual(args.slice(0, 4), ['-n', 'rivet-staging-proof', 'get', 'pods']);
      return { stdout: JSON.stringify({ items: snapshots[reads++] }) };
    },
  };
  await waitForHaFrontendReplacement(gate, before, 30_000, async () => {
    waits++;
  });
  assert.equal(reads, 3);
  assert.equal(waits, 2);
});

test('frontend replacement observation times out without mutating or fabricating browser continuity', async (t) => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const before = [{ metadata: { uid: 'old-web', labels: { 'app.kubernetes.io/component': 'web' } } }];
  let reads = 0;
  const gate = {
    config: { namespace: 'rivet-staging-proof', release: 'rivet-staging-proof' },
    kubectl: async () => {
      reads++;
      return { stdout: JSON.stringify({ items: before }) };
    },
  };
  await assert.rejects(
    waitForHaFrontendReplacement(gate, before, 1000, async (ms) => {
      now += ms;
    }),
    /Original frontend pods remain/,
  );
  assert.equal(reads, 1);
  await assert.rejects(waitForHaFrontendReplacement(gate, [], 1000));
  assert.equal(reads, 1);
});

test('frontend replacement cannot pass on a late empty inventory and bounds the actual child read', async (t) => {
  let now = 0;
  let observedSignal;
  t.mock.method(Date, 'now', () => now);
  const before = [{ metadata: { uid: 'old-web', labels: { 'app.kubernetes.io/component': 'web' } } }];
  const gate = {
    config: { namespace: 'rivet-staging-proof', release: 'rivet-staging-proof' },
    kubectl: async (_args, options) => {
      observedSignal = options.signal;
      now = 1001;
      return { stdout: JSON.stringify({ items: [] }) };
    },
  };
  await assert.rejects(waitForHaFrontendReplacement(gate, before, 1000), /Original frontend pods remain/);
  assert.ok(observedSignal instanceof AbortSignal, 'The child read must share the remaining observation budget');
});

test('frontend replacement preserves cancellation of the owning observation', async () => {
  const controller = new AbortController();
  const failure = Error('owning observation cancelled');
  let started;
  const reading = new Promise((resolve) => {
    started = resolve;
  });
  const before = [{ metadata: { uid: 'old-web', labels: { 'app.kubernetes.io/component': 'web' } } }];
  const gate = {
    config: { namespace: 'rivet-staging-proof', release: 'rivet-staging-proof' },
    kubectl: async (_args, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        started();
      }),
  };
  const pending = withManagedGateSignal(controller.signal, () => waitForHaFrontendReplacement(gate, before, 30000));
  await reading;
  controller.abort(failure);
  await assert.rejects(pending, (error) => error === failure);
  gate.kubectl = () => assert.fail('An aborted observer cannot start another read');
  await assert.rejects(
    withManagedGateSignal(controller.signal, () => waitForHaFrontendReplacement(gate, before, 30000)),
    (error) => error === failure,
  );
});

test('all concrete browser gate families supply the shared method contract', () => {
  for (const Gate of [
    HaReleaseGate,
    ProviderHaReleaseGate,
    RuntimeControlLocalGate,
    CiRetainedKindGate,
    ReusableProviderGate,
  ])
    for (const method of ['pods', 'kubectl', 'requestWorkflow', 'artifact'])
      assert.equal(typeof Gate.prototype[method], 'function', `${Gate.name}.${method}`);
});

test('certified HA rejects absent or mismatched browser release inputs before reading keys', async () => {
  const pair = stagingReleasePair();
  const gate = {
    config: { images: pair.candidate.images },
    assertProofContext: async () => {},
    loadWorkflowKey: async () => assert.fail('invalid browser inputs must fail before side effects'),
  };
  await assert.rejects(runHaReleaseRollout(gate, 'unused', pair.candidate.images, {}), /verified release pair/);
  await assert.rejects(
    runHaReleaseRollout(gate, 'unused', pair.previous.images, {}, pair),
    /differs from the candidate/,
  );
});

test('the browser release identity is explicit and remains stable after gate bookkeeping changes', () => {
  const { previous, candidate } = stagingReleasePair();
  const identity = haBrowserReleaseIdentity({ previous, candidate });
  assert.deepEqual(identity, {
    predecessorManifestDigest: getStudioServerReleaseManifestDigest(previous),
    previousWebDigest: previous.images.web.digest,
    currentWebDigest: candidate.images.web.digest,
  });
  const original = candidate.images.web.digest;
  candidate.images.web.digest = previous.images.web.digest;
  assert.equal(identity.currentWebDigest, original);
  assert.equal(Object.isFrozen(identity), true);
  assert.equal(
    haBrowserReleaseIdentity(undefined),
    undefined,
    'Uncertified local probes retain strict zero-reload behavior',
  );
  assert.throws(() => haBrowserReleaseIdentity({ previous }));
  assert.throws(() => haBrowserReleaseIdentity({ candidate }));
});

test('the actual HA scenario hands its installed baseline and candidate to browser qualification', async () => {
  const { previous, candidate } = stagingReleasePair();
  let transition;
  const gate = {
    config: { context: 'owned-context', namespace: 'owned-namespace', release: 'owned-release' },
    prepare: async () => ({ baseUrl: 'http://unused.invalid' }),
    kubectl: async () => ({ stdout: JSON.stringify({ metadata: { uid: 'owned-uid' } }) }),
    roll: async (_base, _images, _contract, pair) => {
      transition = pair;
      return {};
    },
    artifact: async () => {},
    capture: async () => {},
  };
  await runHaProofScenario(gate, {
    scenario: 'upgrade',
    candidate,
    previous,
    mode: 'bootstrap',
    browserContract: {},
    runIdentity: { repository: 'valerypopoff/rivet2.0', runId: '123', runAttempt: 1 },
  });
  assert.deepEqual(
    transition,
    { previous: candidate, candidate },
    'Bootstrap installs the candidate, not an older release',
  );
});

test('browser setup failures always close the launched browser and preserve the first error', async () => {
  await assert.rejects(
    openHaBrowserSession(
      { launch: () => assert.fail('expired work must not launch') },
      AbortSignal.abort(Error('expired browser work')),
    ),
    /expired browser work/,
  );
  for (const step of ['version', 'newContext', 'addInitScript', 'newPage']) {
    const error = Error(`failed ${step}`);
    let closes = 0;
    const at = (name, result) => () => {
      if (name === step) throw error;
      return result;
    };
    const context = { addInitScript: at('addInitScript'), newPage: at('newPage', {}) };
    const browser = {
      version: at('version', '0.0.0.0'),
      newContext: at('newContext', context),
      close: async () => {
        closes++;
      },
    };
    await assert.rejects(
      openHaBrowserSession({ launch: async () => browser, connect: async () => browser }),
      (result) => result === error,
    );
    assert.equal(closes, 1, step);
  }
  const first = Error('setup failed'),
    cleanup = Error('browser close failed');
  const browser = {
    version: () => '0.0.0.0',
    newContext: async () => {
      throw first;
    },
    close: async () => {
      throw cleanup;
    },
  };
  await assert.rejects(
    openHaBrowserSession({ launch: async () => browser, connect: async () => browser }),
    (error) =>
      error instanceof AggregateError &&
      error.cause === first &&
      error.errors[0] === first &&
      error.errors.includes(cleanup),
  );
});

test('one failed HA cleanup never skips its peers or diagnostics or hides the original failure', async () => {
  for (const failed of ['traffic', 'browser', 'oldest-browser', 'report']) {
    const calls = [],
      first = Error('rollout failed'),
      cleanup = Error(`${failed} failed`);
    const action = (name) => async () => {
      calls.push(name);
      if (name === failed) throw cleanup;
    };
    await assert.rejects(
      settleHaProbeResources(
        ['traffic', 'sampler', 'browser', 'oldest-browser'].map(action),
        [action('report'), action('second-report')],
        first,
      ),
      (error) =>
        error instanceof AggregateError &&
        error.cause === first &&
        error.errors[0] === first &&
        error.errors.includes(cleanup),
    );
    assert.deepEqual(calls, ['traffic', 'sampler', 'browser', 'oldest-browser', 'report', 'second-report']);
  }
  await settleHaProbeResources([async () => {}]);
});

for (const [name, create] of [
  ['Kind', (config) => new HaReleaseGate(config, 'unused-kubectl', 'unused-helm')],
  [
    'provider',
    (config) =>
      new ProviderHaReleaseGate(config, 'unused-kubectl', 'unused-helm', {
        values: {},
        identity: {
          namespaceUid: '11111111-1111-4111-8111-111111111111',
          operation: 'browser-contract',
          clusterServer: 'https://cluster.invalid',
          expiresAt: '2099-01-01T00:00:00Z',
        },
      }),
  ],
]) {
  test(`the real ${name} HA gate supplies fresh scoped pod inventory for browser completion`, async (t) => {
    const gate = create({ context: 'unused-context', namespace: 'rivet-staging-browser', release: 'owned-release' });
    const pod = (uid) => ({
      metadata: { name: 'backend-0', uid, labels: { 'app.kubernetes.io/component': 'backend' } },
      status: { conditions: [{ type: 'Ready', status: 'True' }] },
    });
    let reply = { items: [pod('current')] };
    t.mock.method(gate, 'kubectl', async (args, options) => {
      assert.deepEqual(args, [
        '-n',
        gate.config.namespace,
        'get',
        'pods',
        '-l',
        'app.kubernetes.io/instance=owned-release',
        '-o',
        'json',
      ]);
      assert.equal(options.capture, true);
      if (reply instanceof Error) throw reply;
      return { stdout: JSON.stringify(reply) };
    });
    assert.deepEqual(
      assertHaBrowserOwners(
        [pod('original')],
        await gate.pods(),
        { owner: 'backend-0', incarnation: '11111111-1111-4111-8111-111111111111' },
        { owner: 'backend-0', incarnation: '22222222-2222-4222-8222-222222222222' },
      ),
      { originalPodUid: 'original', nextPodUid: 'current' },
    );
    reply = { items: [pod('replaced-again')] };
    assert.equal((await gate.pods())[0].metadata.uid, 'replaced-again', 'Pod inventories must not be cached');
    reply = {};
    await assert.rejects(gate.pods(), /items array/);
    reply = Error('inventory unavailable');
    await assert.rejects(gate.pods(), (error) => error === reply);
  });
}

test('the browser probe rejects a missing pod reader before starting the browser', async () => {
  await assert.rejects(startHaBrowserProbe({}, 'unused-url', 'unused-root'), /scoped pod inventory reader/);
});

test('only the approved predecessor can reload once after its original run, stored recording and edit settle', () => {
  const web = 'sha256:' + 'a'.repeat(64),
    replacement = 'sha256:' + 'b'.repeat(64);
  assert.equal(needsLegacyHaBrowserReload(LEGACY_IDLE_OWNER_MANIFEST, web, replacement), true);
  for (const args of [
    [undefined, web, replacement],
    [replacement, web, replacement],
    [LEGACY_IDLE_OWNER_MANIFEST, web, web],
    [LEGACY_IDLE_OWNER_MANIFEST, web, replacement, 'pinned-oldest-build'],
    [LEGACY_IDLE_OWNER_MANIFEST, web, undefined],
  ])
    assert.equal(needsLegacyHaBrowserReload(...args), false);
  const { records } = focusedBrowserFixture();
  assertHaBrowserContinuity(records.result.result.browser, LEGACY_IDLE_OWNER_MANIFEST);
  const browser = legacyReloadBrowserFixture(records.result.result.browser);
  assertHaBrowserContinuity(browser, LEGACY_IDLE_OWNER_MANIFEST);
  assertCiBrowserExecution(browser, LEGACY_IDLE_OWNER_MANIFEST);
  assert.throws(() => assertHaBrowserContinuity(browser));
  assert.throws(() => assertHaBrowserContinuity(browser, replacement));
  for (const corrupt of [
    (b) => {
      delete b.compatibility;
    },
    (b) => {
      b.compatibility.policy = 'caller-bypass';
    },
    (b) => {
      b.compatibility.predecessorManifestDigest = replacement;
    },
    (b) => {
      b.compatibility.beforeReloads = 1;
    },
    (b) => {
      b.compatibility.beforeIframeReloads = 1;
    },
    (b) => {
      b.reloads = 2;
    },
    (b) => {
      b.iframeReloads = 0;
    },
    (b) => {
      b.compatibility.recordingVerifiedAt = 8;
    },
    (b) => {
      b.compatibility.savedAt = 8;
    },
    (b) => {
      delete b.compatibility.recordingVerifiedAt;
    },
    (b) => {
      b.compatibility.originalRecordingId = 'unread-recording';
    },
    (b) => {
      b.compatibility.refreshedBuild = b.originalBuild;
    },
    (b) => {
      b.candidateBuild = 'c'.repeat(64);
    },
    (b) => {
      b.acceptedRun.sentRuns = 2;
    },
    (b) => {
      b.acceptedRun.sentResumes = 0;
    },
    (b) => {
      b.postSaveRun.requestId = b.acceptedRun.requestId;
      b.postSaveRun.session = b.acceptedRun.session;
    },
    (b) => {
      b.compatibility.readyAt = 12;
    },
    (b) => {
      b.recordingIds.pop();
    },
  ]) {
    const invalid = structuredClone(browser);
    corrupt(invalid);
    assert.throws(() => assertCiBrowserExecution(invalid, LEGACY_IDLE_OWNER_MANIFEST));
  }
});

test('the original browser deadline prevents new actions, closes uncertain pending actions, and awaits closure', async () => {
  const expired = AbortSignal.abort(Error('original work cutoff'));
  await assert.rejects(
    withManagedGateSignal(expired, () =>
      checkHaBrowserAction({}, 'start-post-save-run', () => assert.fail('Expired work must not dispatch')),
    ),
    /original work cutoff/,
  );
  const controller = new AbortController();
  let closed = 0,
    sent = 0,
    finish;
  const detach = bindHaBrowserDeadline(
    {
      close: async () => {
        closed++;
        finish();
      },
    },
    controller.signal,
  );
  const pending = withManagedGateSignal(controller.signal, () =>
    checkHaBrowserAction({}, 'start-post-save-run', () => {
      sent++;
      return new Promise((resolve) => {
        finish = resolve;
      });
    }),
  );
  controller.abort(Error('original work cutoff'));
  await assert.rejects(pending, /original work cutoff/);
  await detach();
  assert.equal(sent, 1, 'An uncertain action cannot be replayed');
  assert.equal(closed, 1);
  const unconfirmed = bindHaBrowserDeadline(
    {
      close: async () => {
        throw Error('close unconfirmed');
      },
    },
    expired,
  );
  await assert.rejects(unconfirmed(), /close unconfirmed/);
});

test('an uncertain browser action is diagnosed once without replay or replacing its original error', async () => {
  let attempts = 0,
    reads = 0;
  const original = Error('click reply lost');
  const page = {
    locator: () => ({
      evaluate: async () => {
        reads++;
        return { enabled: false, busy: true };
      },
    }),
  };
  await assert.rejects(
    checkHaBrowserAction(page, 'start-post-save-run', () => {
      attempts++;
      throw original;
    }),
    (error) => error === original,
  );
  assert.equal(attempts, 1);
  assert.equal(reads, 1);
  assert.deepEqual(original.haBrowserAction, { step: 'start-post-save-run', controls: { enabled: false, busy: true } });
  const unavailable = Error('read failed');
  await assert.rejects(
    checkHaBrowserAction(
      {
        locator() {
          throw Error('page closed');
        },
      },
      'save-retained-project',
      () => {
        throw unavailable;
      },
    ),
    (error) => error === unavailable,
  );
  assert.equal(unavailable.haBrowserAction.controls.unavailable, true);
  await assert.rejects(checkHaBrowserAction(page, 'unknown', () => assert.fail('unknown step must not run')));
});

test('browser execution owners resolve pod UIDs and process incarnations rather than reusing a StatefulSet name', () => {
  const pod = (uid) => ({
    metadata: { name: 'backend-0', uid, labels: { 'app.kubernetes.io/component': 'backend' } },
    status: { conditions: [{ type: 'Ready', status: 'True' }] },
  });
  const first = { owner: 'backend-0', incarnation: '11111111-1111-4111-8111-111111111111' };
  const next = { owner: 'backend-0', incarnation: '22222222-2222-4222-8222-222222222222' };
  assert.deepEqual(assertHaBrowserOwners([pod('old')], [pod('new')], first, next), {
    originalPodUid: 'old',
    nextPodUid: 'new',
  });
  assertHaBrowserOwners([pod('old')], [pod('old')], first, first); // A web-only update need not replace the backend.
  assert.throws(() => assertHaBrowserOwners([pod('old')], [pod('new')], first, first), /old process route/);
  for (const change of [
    (p) => {
      p.metadata.name = 'foreign';
    },
    (p) => {
      p.metadata.labels['app.kubernetes.io/component'] = 'web';
    },
    (p) => {
      p.metadata.deletionTimestamp = '2026-12-06T00:00:00Z';
    },
    (p) => {
      p.status.conditions[0].status = 'False';
    },
  ]) {
    const invalid = pod('new');
    change(invalid);
    assert.throws(() => assertHaBrowserOwners([pod('old')], [invalid], first, next));
  }
});
