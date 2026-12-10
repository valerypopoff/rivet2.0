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
import { ManagedReleaseGate } from './kubernetes-managed-release-gate.mjs';
import { ProviderHaReleaseGate } from './kubernetes-ha-provider-gate.mjs';
import {
  ensureHaBrowserActionsVisible,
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
  ]) {
    for (const method of ['pods', 'kubectl', 'requestWorkflow', 'artifact', 'authenticateBrowser'])
      assert.equal(typeof Gate.prototype[method], 'function', `${Gate.name}.${method}`);
    assert.equal(Gate.prototype.authenticateBrowser, ManagedReleaseGate.prototype.authenticateBrowser);
  }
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
      { signal: AbortSignal.abort(Error('expired browser work')) },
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
      openHaBrowserSession(
        { launch: async () => browser, connect: async () => browser },
        { gate: startupFixture().gate },
      ),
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
    openHaBrowserSession(
      { launch: async () => browser, connect: async () => browser },
      { gate: startupFixture().gate },
    ),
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

test('required browser authentication rejects HTTP success without a session cookie', async () => {
  const gate = Object.create(ProviderHaReleaseGate.prototype);
  gate.config = { baseUrl: 'https://staging.example.test' };
  gate.secrets = { rivetKey: 'synthetic-browser-key' };
  const context = {
    request: { post: async () => ({ status: () => 204 }) },
    cookies: async () => [],
  };
  await assert.rejects(gate.authenticateBrowser(context), /session cookie/);
});

test('late browser action readiness cannot pass after its original deadline', async (t) => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const page = {
    getByRole: (_role, { name }) => ({
      waitFor: async () => {
        if (name === 'Run recordings') now = 90_001;
      },
      isVisible: async () => true,
    }),
  };
  await assert.rejects(ensureHaBrowserActionsVisible(page), /deadline|Timed out/);
});

function startupFixture() {
  const calls = [];
  const gate = Object.create(ReusableProviderGate.prototype);
  gate.config = { baseUrl: 'http://fixture.test' };
  gate.secrets = { rivetKey: 'synthetic-browser-key' };
  gate.artifact = async () => {};
  const page = {
    url: () => gate.config.baseUrl,
    goto: async () => {
      calls.push('navigate');
    },
    locator: (selector) => ({
      isVisible: async () => false,
      getAttribute: async () => 'a'.repeat(64),
      evaluate: async () => ({ login: false, recordings: true }),
    }),
    getByRole: (_role, { name }) => ({
      waitFor: async () => {
        calls.push(name);
      },
      isVisible: async () => true,
    }),
  };
  const context = {
    addInitScript: async () => {},
    newPage: async () => page,
    request: {
      post: async () => {
        calls.push('authenticate');
        return { status: () => 204 };
      },
    },
    cookies: async () => [{ name: 'rivet_ui_token', value: 'synthetic-cookie' }],
  };
  const browser = {
    version: () => '1',
    newContext: async () => context,
    close: async () => {
      calls.push('close');
    },
  };
  const chromium = {
    launch: async () => {
      calls.push('launch');
      return browser;
    },
  };
  return { calls, gate, page, context, browser, chromium };
}

test('the reusable gate opens an authenticated ready session through the shared startup', async () => {
  const fixture = startupFixture();
  const session = await openHaBrowserSession(fixture.chromium, { gate: fixture.gate });
  assert.equal(session.originalBuild, 'a'.repeat(64));
  assert.ok(fixture.calls.indexOf('authenticate') < fixture.calls.indexOf('navigate'));
  await Promise.all([session.close(), session.close()]);
  await session.settleDeadline();
  assert.equal(fixture.calls.filter((c) => c === 'close').length, 1);
});

test('browser admission rejects missing credentials and foreign origins before launching', async () => {
  for (const kind of ['key', 'method', 'origin', 'build']) {
    const fixture = startupFixture();
    const options = { gate: fixture.gate };
    if (kind === 'key') fixture.gate.secrets = null;
    if (kind === 'method') fixture.gate.authenticateBrowser = undefined;
    if (kind === 'origin') options.baseUrl = 'https://foreign.test';
    if (kind === 'build') options.build = 'mutable';
    await assert.rejects(openHaBrowserSession(fixture.chromium, options));
    assert.deepEqual(fixture.calls, [], kind);
  }
});

test('browser login failure has bounded diagnostics and closes without navigating', async () => {
  for (const kind of ['rejected', 'missing-cookie', 'login-page', 'wrong-build']) {
    const fixture = startupFixture();
    if (kind === 'rejected') fixture.context.request.post = async () => ({ status: () => 401 });
    if (kind === 'missing-cookie') fixture.context.cookies = async () => [];
    if (kind === 'login-page')
      fixture.page.locator = () => ({
        isVisible: async () => true,
        evaluate: async () => ({ login: true }),
      });
    await assert.rejects(
      openHaBrowserSession(fixture.chromium, {
        gate: fixture.gate,
        ...(kind === 'wrong-build' ? { build: 'b'.repeat(64) } : {}),
      }),
      (error) => {
        assert.ok(error.haBrowserStartup);
        assert.equal(JSON.stringify(error.haBrowserStartup).includes('synthetic-browser-key'), false);
        assert.equal(JSON.stringify(error.haBrowserStartup).includes('synthetic-cookie'), false);
        return true;
      },
    );
    assert.equal(fixture.calls.filter((c) => c === 'close').length, 1);
    if (['rejected', 'missing-cookie'].includes(kind)) assert.equal(fixture.calls.includes('navigate'), false);
  }
});

test('cancellation during browser authentication joins its one close and preserves the owner reason', async () => {
  const fixture = startupFixture(),
    controller = new AbortController();
  const original = Error('owner cancelled startup');
  let started, finish;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  fixture.context.request.post = async () => {
    started();
    return new Promise((resolve) => {
      finish = () => resolve({ status: () => 204 });
    });
  };
  fixture.browser.close = async () => {
    fixture.calls.push('close');
    finish();
  };
  const pending = openHaBrowserSession(fixture.chromium, { gate: fixture.gate, signal: controller.signal });
  await ready;
  controller.abort(original);
  await assert.rejects(pending, (error) => error === original);
  assert.equal(fixture.calls.filter((c) => c === 'close').length, 1);
  assert.equal(fixture.calls.includes('navigate'), false);
});

test('an uncertain action expansion is never repeated', async () => {
  let clicks = 0;
  const original = Error('expansion acknowledgement lost');
  const page = {
    getByRole: (_role, { name }) => ({
      waitFor: async () => {},
      isVisible: async () => name !== 'Run statistics',
      click: async () => {
        clicks++;
        throw original;
      },
    }),
  };
  await assert.rejects(ensureHaBrowserActionsVisible(page), (error) => error === original);
  assert.equal(clicks, 1);
});

test('the startup deadline includes authentication and closes a pending request exactly once', async () => {
  const fixture = startupFixture();
  let finish;
  fixture.context.request.post = () =>
    new Promise((resolve) => {
      finish = () => resolve({ status: () => 204 });
    });
  fixture.browser.close = async () => {
    fixture.calls.push('close');
    finish?.();
  };
  await assert.rejects(
    openHaBrowserSession(fixture.chromium, { gate: fixture.gate, timeoutMs: 20 }),
    /startup deadline/,
  );
  assert.equal(fixture.calls.filter((call) => call === 'close').length, 1);
  assert.equal(fixture.calls.includes('navigate'), false);
});

test('startup registers page observers before navigation can emit connection evidence', async () => {
  const fixture = startupFixture(),
    handlers = new Map(),
    events = [];
  fixture.page.on = (name, listener) => {
    handlers.set(name, listener);
  };
  fixture.page.goto = async () => {
    handlers.get('websocket')?.('initial-owner');
    handlers.get('response')?.('initial-config');
    handlers.get('pageerror')?.('initial-page-error');
  };
  const session = await openHaBrowserSession(fixture.chromium, {
    gate: fixture.gate,
    pageListeners: {
      websocket: (value) => events.push(value),
      response: (value) => events.push(value),
      pageerror: (value) => events.push(value),
    },
  });
  try {
    assert.deepEqual(events, ['initial-owner', 'initial-config', 'initial-page-error']);
  } finally {
    await session.close();
    await session.settleDeadline();
  }
});

test('failed observer installation closes startup resources and preserves its error', async () => {
  const fixture = startupFixture(),
    failure = Error('observer installation failed');
  fixture.page.on = () => {
    throw failure;
  };
  await assert.rejects(
    openHaBrowserSession(fixture.chromium, { gate: fixture.gate, pageListeners: { websocket() {} } }),
    (error) => error === failure && error.haBrowserStartup.stage === 'observers',
  );
  assert.equal(fixture.calls.filter((call) => call === 'close').length, 1);
  assert.equal(fixture.calls.includes('authenticate'), false);
});

test('an expired init script cannot allocate another page', async (t) => {
  const fixture = startupFixture();
  let now = 0,
    pages = 0;
  t.mock.method(Date, 'now', () => now);
  fixture.context.addInitScript = async () => {
    now = 90_001;
  };
  fixture.context.newPage = async () => {
    pages++;
    return fixture.page;
  };
  await assert.rejects(openHaBrowserSession(fixture.chromium, { gate: fixture.gate }), /deadline/);
  assert.equal(pages, 0);
});
