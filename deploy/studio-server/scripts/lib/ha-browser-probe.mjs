import assert from 'node:assert/strict';
import { rootStructuralMutation } from './structural-fixture-admission.mjs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parse, stringify } from 'yaml';
import { createHaBrowserRunObserver } from './ha-browser-transport.mjs';
import {
  assertHaBrowserGate,
  observeHaBrowserControls,
  checkHaBrowserAction,
  assertHaBrowserOwners,
  bindHaBrowserDeadline,
  settleHaProbeResources,
} from './ha-browser-actions.mjs';
import { verifyBrowserRecordings } from '../qualification/fixture-recordings.mjs';
import { pollStagingReadiness, pollManagedStagingReadiness } from './staging-readiness-poll.mjs';
import { managedGateSignal } from './managed-gate-command.mjs';
import { getStudioServerReleaseManifestDigest } from './studio-server-release-manifest.mjs';
import {
  needsLegacyHaBrowserReload,
  assertHaBrowserContinuity,
  LEGACY_IDLE_OWNER_MANIFEST,
  LEGACY_IDLE_OWNER_POLICY,
} from './ha-browser-compatibility.mjs';

/** Direct probes share the prepared CI browser with the Playwright runner. */
export async function launchHaBrowser(chromium, env = process.env, timeout = 30_000) {
  if (env.PW_TEST_CONNECT_WS_ENDPOINT) {
    if (
      env.PW_TEST_CONNECT_WS_ENDPOINT !== 'ws://127.0.0.1:3100/' ||
      env.PW_TEST_CONNECT_EXPOSE_NETWORK !== '<loopback>'
    )
      throw Error('The HA CI browser requires the exact loopback endpoint and loopback-only network exposure.');
    return chromium.connect(env.PW_TEST_CONNECT_WS_ENDPOINT, {
      timeout: Math.min(15_000, timeout),
      exposeNetwork: '<loopback>',
    });
  }
  return chromium.launch({ timeout, headless: true, executablePath: env.PLAYWRIGHT_EXECUTABLE_PATH || undefined });
}

export async function openHaBrowserSession(
  chromium,
  {
    gate,
    baseUrl = gate?.config?.baseUrl,
    build,
    label = 'startup',
    pageListeners = {},
    signal = managedGateSignal(),
    timeoutMs = 90_000,
  } = {},
) {
  signal?.throwIfAborted();
  assertHaBrowserGate(gate, baseUrl);
  if (build !== undefined) assert.match(build, /^[a-f0-9]{64}$/, 'Browser build must be an immutable asset digest');
  const started = performance.now();
  const startup = { stage: 'launch' };
  let browser, page, closed;
  let detachStartup = async () => {};
  const close = () => (closed ??= Promise.resolve().then(() => browser?.close()));
  try {
    const session = await pollManagedStagingReadiness(
      async (remaining) => {
        browser = await launchHaBrowser(chromium, process.env, Math.min(30_000, remaining()));
        detachStartup = bindHaBrowserDeadline({ close }, managedGateSignal());
        remaining();
        const chromiumVersion = browser.version();
        startup.stage = 'context';
        const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
        remaining();
        await context.addInitScript(() =>
          localStorage.setItem('recoil-persist', JSON.stringify({ defaultExecutor: 'nodejs', recordExecutions: true })),
        );
        remaining();
        page = await context.newPage();
        remaining();
        startup.stage = 'observers';
        for (const [event, listener] of Object.entries(pageListeners)) page.on(event, listener);
        remaining();
        startup.stage = 'authentication';
        startup.authentication = await gate.authenticateBrowser(context, { baseUrl, remaining });
        remaining();
        startup.stage = 'dashboard';
        const url = new URL(baseUrl);
        if (build) url.searchParams.set('webBuild', build);
        await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: remaining() });
        remaining();
        assert.equal(new URL(page.url()).origin, new URL(baseUrl).origin, 'Browser left its approved origin');
        assert.equal(await page.locator('#gate-key').isVisible(), false, 'Browser remained on the login page');
        await ensureHaBrowserActionsVisible(page, { remaining });
        startup.stage = 'build';
        const originalBuild = await page
          .locator('meta[name="rivet-web-build"]')
          .getAttribute('content', { timeout: remaining() });
        remaining();
        assert.match(originalBuild ?? '', /^[a-f0-9]{64}$/);
        if (build) assert.equal(originalBuild, build, 'the oldest UI must not silently resolve to the current build');
        startup.stage = 'ready';
        return { browser, context, page, chromiumVersion, originalBuild };
      },
      {
        timeoutMs,
        intervalMs: 1,
        signal,
        timeoutMessage: 'Browser startup deadline expired',
      },
    );
    await detachStartup();
    signal?.throwIfAborted();
    return { ...session, close, settleDeadline: bindHaBrowserDeadline({ close }, signal) };
  } catch (error) {
    if (error && typeof error === 'object' && Object.isExtensible(error))
      error.haBrowserStartup = {
        ...startup,
        authentication: error.haBrowserAuthentication ?? startup.authentication,
        elapsedMs: Math.round(performance.now() - started),
        controls: page ? await observeHaBrowserControls(page) : { unavailable: true },
      };
    await settleHaProbeResources(
      [close, detachStartup],
      [
        () =>
          gate.artifact(
            `ha-browser-${label}-startup.json`,
            JSON.stringify(error?.haBrowserStartup ?? { unavailable: true }),
          ),
      ],
      error,
    );
    throw error;
  }
}

/** Snapshot verified release inputs, independent of mutable gate bookkeeping. */
export function haBrowserReleaseIdentity(transition) {
  if (transition === undefined) return undefined;
  const { previous, candidate } = transition;
  getStudioServerReleaseManifestDigest(candidate);
  return Object.freeze({
    predecessorManifestDigest: getStudioServerReleaseManifestDigest(previous),
    previousWebDigest: previous.images.web.digest,
    currentWebDigest: candidate.images.web.digest,
  });
}

/** Older dashboards show all actions; fresh dashboards start compact. Use the
 * actual expansion control without changing storage or reloading a retained tab. */
export async function ensureHaBrowserActionsVisible(page, { remaining } = {}) {
  if (!remaining)
    return pollManagedStagingReadiness(
      (budget) => ensureHaBrowserActionsVisible(page, { remaining: budget }).then(() => true),
      { timeoutMs: 90_000, intervalMs: 1, timeoutMessage: 'Browser action readiness deadline expired' },
    );
  await page.getByRole('button', { name: 'Run recordings', exact: true }).waitFor({ timeout: remaining() });
  remaining();
  const statistics = page.getByRole('button', { name: 'Run statistics', exact: true });
  const visible = await statistics.isVisible();
  remaining();
  if (!visible) {
    await page.getByRole('button', { name: 'Show all actions', exact: true }).click({ timeout: remaining() });
    remaining(); // The expansion action is never retried.
  }
  await statistics.waitFor({ timeout: remaining() });
  remaining();
}

/** Retained fixtures live in their owned root folder. Closed tree folders do
 * not render their project rows; use the normal UI expansion before opening. */
export async function revealHaFixtureFolder(page, folder, expect) {
  if (!folder) return;
  assert.ok(folder.relativePath && !folder.relativePath.includes('/'));
  const row = page.locator('.folder-row').filter({ has: page.getByText(folder.relativePath, { exact: true }) });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  if ((await row.getAttribute('aria-expanded')) === 'false') await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 });
}

/** The global first page is continuously displaced by the traffic proof. Use
 * the real workflow selector, including in a retained predecessor/oldest UI. */
export async function selectHaBrowserRecordingWorkflow(page, workflowName, expect) {
  const modal = page.getByTestId('run-recordings-modal');
  await modal.locator('.run-recordings-selector-section .run-recordings-select__control').click();
  await page
    .locator('.run-recordings-select__option')
    .filter({
      has: page.getByText(workflowName, { exact: true }),
    })
    .click();
  await expect(modal.locator('.run-recordings-workflow-name')).toHaveText(workflowName);
}

/** Retained browsers may still have sidebar Save; current browsers put it in
 * the project's context menu. Open that menu only when actually saving, so it
 * cannot intercept the paused-run/continuity proof's editor interactions. */
export async function saveHaBrowserProject(page, projectName, expect) {
  const save = page.locator('.active-project-save-button');
  if (!(await save.isVisible())) {
    const row = page.locator('.project-row').filter({ hasText: projectName });
    await expect(row).toHaveCount(1);
    const box = await row.boundingBox();
    assert.ok(box, 'the retained project must be visible before opening its actions');
    await row.click({ button: 'right', position: { x: box.width - 2, y: box.height / 2 } });
    await expect(save).toBeVisible();
  }
  await save.click();
  const menu = page.locator('.workflow-project-context-menu-with-summary');
  if (await menu.isVisible()) {
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  }
}

/** One deliberate reload after the old run, durable recording and edit save
 * have been verified. Reopen through the normal UI, never a hidden Run API. */
export async function reloadSavedHaBrowserProject(page, projectName, expect, folder) {
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
  await ensureHaBrowserActionsVisible(page);
  const refreshedBuild = await page.locator('meta[name="rivet-web-build"]').getAttribute('content', { timeout: 30000 });
  assert.match(refreshedBuild ?? '', /^[a-f0-9]{64}$/);
  const iframe = page.frameLocator('iframe');
  await iframe
    .locator(`meta[name="rivet-web-build"][content="${refreshedBuild}"]`)
    .waitFor({ state: 'attached', timeout: 30000 });
  await revealHaFixtureFolder(page, folder, expect);
  await page.locator('.project-row').filter({ hasText: projectName }).dblclick();
  return refreshedBuild;
}

/** Backend-only proofs must not claim web-pod replacement (or accept an
 * unintended one). Ordinary frontend proofs retain the stricter default. */
export function assertHaBrowserWebPods(before, pods, frontendReplacement = true) {
  const originals = before.filter((p) => p.metadata.labels?.['app.kubernetes.io/component'] === 'web');
  assert.ok(originals.length > 0, 'the original web inventory is required');
  assert.ok(originals.every((p) => typeof p.metadata.uid === 'string' && p.metadata.uid));
  assert.ok(
    originals.every((p) => pods.some((current) => current.metadata.uid === p.metadata.uid) !== frontendReplacement),
    frontendReplacement
      ? 'all original web pods must be gone'
      : 'backend-only qualification must retain the original web pods',
  );
}

export async function waitForHaFrontendReplacement(
  gate,
  before,
  timeoutMs,
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
) {
  assert.ok(Number.isSafeInteger(timeoutMs) && timeoutMs > 0);
  const originals = before.filter((p) => ['web', 'proxy'].includes(p.metadata.labels?.['app.kubernetes.io/component']));
  assert.ok(originals.some((p) => p.metadata.labels['app.kubernetes.io/component'] === 'web'));
  assert.ok(originals.every((p) => typeof p.metadata.uid === 'string' && p.metadata.uid));
  const uids = new Set(originals.map((p) => p.metadata.uid));
  const deadline = Date.now() + timeoutMs;
  const signal = AbortSignal.any([managedGateSignal(), AbortSignal.timeout(timeoutMs)].filter(Boolean));
  const expired = () => Error('Original frontend pods remain; paused browser proof was not released');
  while (true) {
    signal.throwIfAborted();
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw expired();
    const pods = JSON.parse(
      (
        await gate.kubectl(
          [
            '-n',
            gate.config.namespace,
            'get',
            'pods',
            '-l',
            `app.kubernetes.io/instance=${gate.config.release}`,
            '-o',
            'json',
          ],
          { capture: true, signal },
        )
      ).stdout,
    ).items;
    if (Date.now() >= deadline) throw expired();
    if (pods.every((p) => !uids.has(p.metadata.uid))) return;
    await wait(Math.min(1000, deadline - Date.now()));
  }
}

/** Publish an older certified UI into this disposable installation's retained
 * asset namespace. The publisher has no Service and is removed before rollout. */
export async function publishHaBrowserBaseline(gate, image) {
  await (gate.assertProofContext ?? gate.assertLocalContext).call(gate);
  assert.ok(image?.repository && /^sha256:[a-f0-9]{64}$/.test(image.digest), 'baseline must be an immutable image');
  const kube = (args, extra = {}) => gate.kubectl(['-n', gate.config.namespace, ...args], { capture: true, ...extra });
  const pods = JSON.parse(
    (
      await kube([
        'get',
        'pods',
        '-l',
        `app.kubernetes.io/instance=${gate.config.release},app.kubernetes.io/component=web`,
        '-o',
        'json',
      ])
    ).stdout,
  ).items;
  const template = pods.find((p) => p.status.conditions?.some((c) => c.type === 'Ready' && c.status === 'True'));
  assert.ok(template, 'a ready web template is required for baseline publication');
  const owner = randomUUID();
  const name = `browser-baseline-${owner.slice(0, 8)}`;
  const container = template.spec.containers.find((c) => c.name === 'web');
  // This publisher never joins a Service or receives user work. Do not inherit
  // serving-pod edge-drain hooks, which can outlast its bounded cleanup wait.
  const { lifecycle: _servingLifecycle, ...publisherContainer } = container;
  const pod = {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: { name, labels: { 'rivet.dev/browser-publisher': owner } },
    spec: {
      restartPolicy: 'Never',
      securityContext: template.spec.securityContext,
      imagePullSecrets: template.spec.imagePullSecrets,
      volumes: template.spec.volumes,
      containers: [{ ...publisherContainer, image: `${image.repository}@${image.digest}` }],
    },
  };
  let uid, published, failure;
  const observe = async () => {
    const current = JSON.parse((await kube(['get', 'pod', name, '-o', 'json'])).stdout);
    assert.equal(current.metadata.uid, uid, 'Browser publisher UID changed');
    assert.equal(current.metadata.labels?.['rivet.dev/browser-publisher'], owner);
    assert.equal(current.spec.containers[0].image, `${image.repository}@${image.digest}`);
    return current;
  };
  try {
    const created = JSON.parse(
      (await kube(['create', '-f', '-', '-o', 'json'], { input: JSON.stringify(pod) })).stdout,
    );
    assert.equal(created.metadata.name, name);
    assert.ok(created.metadata.uid, 'Browser publisher creation was not acknowledged');
    uid = created.metadata.uid;
    await kube(['wait', '--for=condition=Ready', `pod/${name}`, '--timeout=180s']);
    await observe();
    const result = await kube([
      'exec',
      name,
      '-c',
      'web',
      '--',
      'node',
      '--input-type=module',
      '-e',
      "console.log((await fetch('http://127.0.0.1:3000/')).headers.get('x-rivet-web-build'))",
    ]);
    const build = result.stdout.trim();
    assert.match(build, /^[a-f0-9]{64}$/);
    await gate.recordBrowserAssets?.({ name, uid, owner, image });
    published = { ...image, build };
  } catch (error) {
    failure = error;
  } finally {
    // Never delete an unacknowledged create or a same-name replacement.
    if (uid) {
      try {
        await observe();
        await kube(['delete', '--raw', `/api/v1/namespaces/${gate.config.namespace}/pods/${name}`, '-f', '-'], {
          input: JSON.stringify({ apiVersion: 'v1', kind: 'DeleteOptions', preconditions: { uid } }),
        });
        await kube(['wait', '--for=delete', `pod/${name}`, '--timeout=60s']);
      } catch (cleanup) {
        failure = failure ? new AggregateError([failure, cleanup], 'Browser publication and cleanup failed') : cleanup;
      }
    }
  }
  if (failure) throw failure;
  return published;
}

/** Resolve exactly the dependencies used by the host-side HA browser probe. */
export function loadHaBrowserRuntime(rootDir) {
  const require = createRequire(path.join(rootDir, 'packages/studio-server-web/package.json'));
  const { chromium, expect } = require('@playwright/test');
  const { ExecutorReliableInbox, ExecutionRecorder } = require('@valerypopoff/rivet2-core');
  assert.equal(typeof chromium.connect, 'function');
  assert.equal(typeof expect, 'function');
  assert.equal(typeof ExecutorReliableInbox, 'function');
  assert.equal(typeof ExecutionRecorder.deserializeFromString, 'function');
  return {
    chromium,
    expect,
    ExecutorReliableInbox,
    ExecutionRecorder,
    playwrightVersion: require('@playwright/test/package.json').version,
  };
}

/** Actual production dashboard retained across the same release operation as
 * the execution probes. Only disposable fixture browsers are controlled. */
export async function startHaBrowserProbe(
  gate,
  baseUrl,
  rootDir,
  { build, label = 'predecessor', template, transition } = {},
) {
  assertHaBrowserGate(gate, baseUrl);
  const workSignal = managedGateSignal();
  workSignal?.throwIfAborted();
  const identity = haBrowserReleaseIdentity(transition);
  const predecessorManifestDigest = identity?.predecessorManifestDigest;
  const { chromium, expect, ExecutorReliableInbox, ExecutionRecorder, playwrightVersion } =
    loadHaBrowserRuntime(rootDir);
  const owners = [],
    events = [];
  const sockets = new Map();
  const transport = createHaBrowserRunObserver({
    createReliableInbox: (expired) => new ExecutorReliableInbox(expired),
  });
  let bindingFailure = false;
  const bound = (check) => {
    assert.equal(bindingFailure, false, 'Browser run was sent without a ready, identified executor session');
    return check();
  };
  const record = (event) => {
    events.push({ at: Date.now(), ...event });
    if (events.length > 100) events.shift();
  };
  const pageListeners = {};
  pageListeners.websocket = (socket) => {
    const parts = new URL(socket.url()).pathname.split('/');
    if (parts.slice(0, 4).join('/') !== '/ws/executor/owner') return;
    owners.push(parts[4]);
    if (owners.length > 100) owners.shift();
    const state = transport.open();
    state.owner = parts[4];
    state.incarnation = parts[5]; // The trailing signed routing capability is never retained.
    sockets.set(socket, state);
    record({ direction: 'connected', owner: parts[4] });
    socket.on('close', () => {
      transport.close(state);
      sockets.delete(socket);
      record({ direction: 'closed', owner: parts[4] });
    });
    socket.on('framesent', (frame) => {
      let message;
      try {
        message = JSON.parse(String(frame.payload));
      } catch {
        return; // Static-data frames are not control diagnostics.
      }
      if (!message || typeof message !== 'object') return;
      try {
        transport.sent(state, message);
      } catch {
        // Event-listener errors must reach the owning probe's normal failure
        // and cleanup path, not become an uncaught asynchronous exception.
        bindingFailure = true;
        record({ direction: 'invalid-run-binding', socket: state.id });
      }
      if (['run', 'pause', 'resume', 'abort'].includes(message.type))
        record({ direction: 'sent', socket: state.id, message: message.type, requestId: message.data?.requestId });
    });
    socket.on('framereceived', (frame) => {
      let message;
      try {
        message = JSON.parse(String(frame.payload));
      } catch {
        return; // Binary recordings are not protocol diagnostics.
      }
      try {
        transport.receive(state, message);
        if (
          [
            'start',
            'done',
            'error',
            'pause',
            'resume',
            'executor-owner-retiring',
            'executor-session',
            'executor-session-ready',
          ].includes(message.message)
        ) {
          record({
            direction: 'received',
            socket: state.id,
            message: message.message,
            requestId: message.requestId,
            projectId: message.data?.project?.metadata?.id,
            sequence: message.rivetSequence,
            protocol: message.data?.protocol,
            resumed: message.data?.resumed,
          });
        }
      } catch {
        bindingFailure = true;
        record({ direction: 'invalid-receive-binding', socket: state.id });
      }
    });
  };
  const errors = [],
    failedAssets = [];
  const apiObservations = { saveResponses: 0, saveFailures: 0, ownerDiscoveryResponses: 0, ownerDiscoveryFailures: 0 };
  pageListeners.pageerror = (error) => errors.push(error.message);
  pageListeners.response = (response) => {
    const route = new URL(response.url()).pathname;
    if (['/api/config', '/api/projects/save'].includes(route)) {
      const operation = route === '/api/config' ? 'ownerDiscovery' : 'save';
      apiObservations[`${operation}Responses`]++;
      if (response.status() >= 400) apiObservations[`${operation}Failures`]++;
      record({
        direction: 'api-response',
        operation: route === '/api/config' ? 'owner-discovery' : 'save',
        status: response.status(),
      });
    }
    if (response.url().includes('/__rivet_web/') && response.status() >= 400)
      failedAssets.push(`${response.status()} ${new URL(response.url()).pathname}`);
  };
  const {
    context,
    page,
    close: closeBrowser,
    settleDeadline,
    chromiumVersion,
    originalBuild,
  } = await openHaBrowserSession(chromium, { gate, baseUrl, build, label, signal: workSignal, pageListeners });
  const runtime = {
    node: process.version,
    playwright: playwrightVersion,
    chromium: chromiumVersion,
  };
  let cleanupPausedRun = async () => {};
  let resumeAttempted = false;
  let closing;
  const close = () =>
    (closing ??= (async () => {
      const failures = [];
      try {
        if (!workSignal?.aborted) await cleanupPausedRun();
        assert.equal(bindingFailure, false, 'A possibly unbound Run cannot establish settlement');
        await expect.poll(() => transport.settled(), { timeout: 60000 }).toBe(true);
      } catch (error) {
        failures.push(error);
        await gate
          .artifact(`ha-browser-${label}-cleanup.json`, JSON.stringify({ error: String(error) }))
          .catch(() => {});
      } finally {
        transport.clear();
        try {
          await closeBrowser();
        } catch (error) {
          failures.push(error);
        }
        try {
          await settleDeadline();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length) throw new AggregateError(failures, 'Browser caller settlement is unconfirmed');
    })());
  try {
    bound(() => true);
    assert.deepEqual(errors, [], 'Browser startup must not have page errors');
    assert.deepEqual(failedAssets, [], 'Browser startup assets must load');
    const project = parse(template);
    const marker = `browser-${label}-${randomUUID()}`;
    project.data.metadata.id = randomUUID();
    project.data.metadata.title = marker;
    delete project.data.uiGraphs;
    const graph = project.data.graphs[project.data.metadata.mainGraphId];
    graph.nodes = {
      '[browser-value]:text "Browser value"': {
        data: { text: marker },
        visualData: '100/120/260/null//',
        outgoingConnections: ['output->"Browser delay" browser-delay/input1'],
      },
      '[browser-delay]:delay "Browser delay"': {
        data: { delay: 20000, useDelayInput: false },
        visualData: '450/120/260/null//',
        outgoingConnections: ['output1->"Browser result" browser-result/value'],
      },
      '[browser-result]:graphOutput "Browser result"': {
        data: { id: 'result', dataType: 'string' },
        visualData: '800/120/260/null//',
      },
    };
    const upload = await gate.requestWorkflow(baseUrl, '/api/workflows/projects/upload', {
      method: 'POST',
      headers: { 'X-Rivet-Namespace-Intent': '1' },
      body: JSON.stringify({
        folderRelativePath: '',
        mutation: rootStructuralMutation(),
        fileName: `${marker}.rivet-project`,
        contents: stringify(project),
      }),
    });
    const relativePath = upload.project.relativePath;
    const recordings = [];
    page.on('response', async (response) => {
      if (
        new URL(response.url()).pathname !== '/api/workflows/local-editor-recordings' ||
        response.request().method() !== 'POST'
      )
        return;
      const body = response.request().postDataJSON();
      if (body.projectId !== project.data.metadata.id && body.projectId !== upload.project.projectMetadataId) return;
      try {
        recordings.push({ status: response.status(), body, result: await response.json() });
      } catch (error) {
        errors.push(`Recording acknowledgement: ${error.message}`);
      }
    });
    let token = randomUUID();
    await page.evaluate((token) => {
      window.__haBrowserContinuity = token;
    }, token);
    const iframe = page.frameLocator('iframe');
    const dirtyProject = iframe.locator('.projects-container .project.active.has-unsaved-changes');
    await iframe
      .locator(`meta[name="rivet-web-build"][content="${originalBuild}"]`)
      .waitFor({ state: 'attached', timeout: 90_000 });
    let reloads = 0,
      iframeReloads = 0;
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) reloads++;
      else if (frame.parentFrame() === page.mainFrame() && frame.url() !== 'about:blank') iframeReloads++;
    });
    await revealHaFixtureFolder(page, gate.fixtureFolder, expect);
    await page.locator('.project-row').filter({ hasText: marker }).dblclick();
    const value = iframe.locator('.node[data-nodeid="browser-value"]');
    const result = iframe.locator('.node[data-nodeid="browser-result"]');
    await expect(value).toBeVisible({ timeout: 90_000 });
    await result.evaluate((node) => {
      const view = node.ownerDocument.defaultView;
      view.__haNodeStates = [{ at: Date.now(), className: node.className }];
      new MutationObserver(() => {
        view.__haNodeStates.push({ at: Date.now(), className: node.className });
        if (view.__haNodeStates.length > 100) view.__haNodeStates.shift();
      }).observe(node, { attributes: true, attributeFilter: ['class'] });
    });
    await iframe.locator('.run-button button').first().click();
    // The real Node execution starts before the upgrade, not a synthetic UI sentinel.
    await expect(iframe.locator('.run-button')).toContainText('Abort', { timeout: 30_000 });
    await expect(value).toHaveClass(/success/, { timeout: 30_000 });
    cleanupPausedRun = async () => {
      if (!resumeAttempted && (await iframe.locator('.pause-button.paused').isVisible())) {
        await expect.poll(() => transport.ready(sockets.values()), { timeout: 60_000 }).toBe(true);
        resumeAttempted = true;
        transport.click(sockets.values());
        await iframe.locator('.pause-button button').click();
        await expect(iframe.locator('.pause-button.paused')).toHaveCount(0, { timeout: 30_000 });
      }
    };
    await iframe.locator('.pause-button button').click();
    await expect(iframe.locator('.pause-button')).toHaveClass(/paused/, { timeout: 30_000 });
    await expect.poll(() => bound(() => transport.accepted()), { timeout: 30_000 }).toBe(true);
    await value.locator('.edit-button').dispatchEvent('click');
    const input = iframe.locator('.monaco-editor textarea').first();
    await input.focus();
    await input.press('ControlOrMeta+a');
    await input.press('Backspace');
    const edited = `${marker}-unsaved`;
    await page.keyboard.insertText(edited);
    await input.press('Escape');
    await expect(dirtyProject).toBeVisible({ timeout: 30_000 });
    const originalSockets = [...sockets.values()].filter((socket) => !socket.closed);
    assert.ok(originalSockets.length > 0, 'the accepted Node run must have a physical executor observer');
    const capture = async (stage) => {
      const state = {
        stage,
        errors,
        failedAssets,
        owners,
        events,
        sockets: [...sockets.values()],
        originalSockets,
        acceptedRun: transport.snapshot(),
        bindingFailure,
        reloads,
        iframeReloads,
        nodeStates: await result.evaluate((node) => node.ownerDocument.defaultView.__haNodeStates),
        unsavedEditVisible: await dirtyProject.isVisible(),
        recordings: recordings.map((r) => ({
          status: r.status,
          recordingId: r.result.recordingId,
          outcome: r.body.status,
        })),
        resultClass: await result.getAttribute('class'),
        resultText: await result.innerText(),
        runControls: await iframe.locator('.run-button').allTextContents(),
      };
      await gate.artifact(`ha-browser-${label}-${stage}.json`, JSON.stringify(state, null, 2));
      await page.screenshot({ path: path.join(gate.config.artifactsDir, `ha-browser-${label}-${stage}.png`) });
      return state;
    };
    let resumedAfterFrontend = false;
    const resume = async (replacedProxy) => {
      await expect
        .poll(() => bound(() => transport.ready(sockets.values(), { replacedProxy })), {
          timeout: 60_000,
          message: replacedProxy
            ? 'The accepted run socket must close and its retained session must finish replay before Resume'
            : 'Retained API session must be ready before Resume',
        })
        .toBe(true);
      await expect(iframe.locator('.run-button')).toContainText('Abort');
      await expect(iframe.locator('.pause-button')).toHaveClass(/paused/);
      assert.equal(recordings.length, 0, 'the initial browser run must still be accepted and paused');
      resumeAttempted = true;
      transport.click(sockets.values(), { replacedProxy });
      await iframe.locator('.pause-button button').click();
      record({ direction: 'resume-click-completed' });
      await expect(iframe.locator('.pause-button.paused')).toHaveCount(0, { timeout: 30_000 });
      await expect.poll(() => recordings.length, { timeout: 90_000 }).toBe(1);
      await expect(result).toHaveClass(/success/);
      transport.assertResumed();
    };
    let execution;
    const finishExecution = () =>
      (execution ??= (async () => {
        assert.equal(resumedAfterFrontend, true, 'The original accepted run must survive the transition');
        const originalOutputs = { result: { type: 'string', value: marker }, cost: { type: 'number', value: 0 } };
        const editedOutputs = { result: { type: 'string', value: edited }, cost: { type: 'number', value: 0 } };
        let recordingDeadline;
        const readRecordings = (outputs) => {
          recordingDeadline ??= Date.now() + 90000;
          const timeoutMs = recordingDeadline - Date.now();
          assert.ok(timeoutMs > 0, 'The original recording read-back budget expired');
          return verifyBrowserRecordings(
            gate,
            baseUrl,
            recordings,
            outputs,
            (serialized) => ExecutionRecorder.deserializeFromString(serialized).events,
            (label, check) =>
              pollStagingReadiness(check, {
                timeoutMs,
                intervalMs: 500,
                timeoutMessage: label,
                signal: workSignal,
              }),
          );
        };
        await checkHaBrowserAction(page, 'verify-retained-result', async () => {
          await capture('after-upgrade');
          await expect(result).toHaveClass(/success/, { timeout: 90000 });
          await expect.poll(() => recordings.length, { timeout: 90000 }).toBe(1);
          transport.assertOutput(originalOutputs);
        });
        await checkHaBrowserAction(page, 'verify-retained-edit', async () => {
          await expect(dirtyProject).toBeVisible();
          await value.locator('.edit-button').dispatchEvent('click');
          await expect(iframe.locator('.monaco-editor .view-lines').first()).toContainText(edited);
          await iframe.locator('.monaco-editor textarea').first().press('Escape');
        });
        let savedAt;
        await checkHaBrowserAction(page, 'save-retained-project', async () => {
          await saveHaBrowserProject(page, marker, expect);
          await expect(dirtyProject).toHaveCount(0, { timeout: 30000 });
          const saved = await gate.requestWorkflow(baseUrl, '/api/workflows/projects/download', {
            method: 'POST',
            body: JSON.stringify({ relativePath, version: 'live' }),
          });
          assert.ok(saved.includes(edited), 'The actual edit must be persisted by the candidate API');
          savedAt = Date.now();
          record({ direction: 'saved-edit-read-back' });
        });
        let compatibility;
        if (
          needsLegacyHaBrowserReload(
            predecessorManifestDigest,
            identity?.previousWebDigest,
            identity?.currentWebDigest,
            build,
          )
        ) {
          await checkHaBrowserAction(page, 'reload-saved-legacy-project', async () => {
            assert.equal(await page.evaluate(() => window.__haBrowserContinuity), token);
            assert.equal(reloads, 0);
            assert.equal(iframeReloads, 0);
            const [originalRecordingId] = await readRecordings([originalOutputs]);
            compatibility = {
              policy: LEGACY_IDLE_OWNER_POLICY,
              predecessorManifestDigest: LEGACY_IDLE_OWNER_MANIFEST,
              beforeReloads: reloads,
              beforeIframeReloads: iframeReloads,
              originalRecordingId,
              recordingVerifiedAt: Date.now(),
              savedAt,
              reloadedAt: Date.now(),
            };
            compatibility.refreshedBuild = await reloadSavedHaBrowserProject(page, marker, expect, gate.fixtureFolder);
            assert.notEqual(compatibility.refreshedBuild, originalBuild, 'Reload must obtain the fixed new client');
            await expect(value).toBeVisible();
            await value.locator('.edit-button').dispatchEvent('click');
            await expect(iframe.locator('.monaco-editor .view-lines').first()).toContainText(edited);
            await iframe.locator('.monaco-editor textarea').first().press('Escape');
            compatibility.readyAt = Date.now();
            token = randomUUID();
            await page.evaluate((token) => {
              window.__haBrowserContinuity = token;
            }, token);
            record({ direction: 'approved-legacy-save-reload' });
          });
        }
        const acceptedRun = transport.nextRun();
        await checkHaBrowserAction(page, 'start-post-save-run', () =>
          iframe.locator('.run-button button').first().click(),
        );
        let postSaveRun;
        await checkHaBrowserAction(page, 'verify-post-save-run', async () => {
          await expect
            .poll(() => bound(() => transport.snapshot()?.completedAt !== undefined), { timeout: 90000 })
            .toBe(true);
          postSaveRun = transport.assertOutput(editedOutputs);
          await expect.poll(() => recordings.length, { timeout: 90000 }).toBe(2);
          await expect(result).toHaveClass(/success/);
        });
        const ids = await readRecordings([originalOutputs, editedOutputs]);
        assert.equal(await page.evaluate(() => window.__haBrowserContinuity), token);
        assert.deepEqual(errors, []);
        const proof = {
          runtime,
          passed: true,
          originalBuild,
          reloads,
          iframeReloads,
          savedByCandidate: true,
          outputs: true,
          newRun: true,
          recordingIds: ids,
          acceptedRun,
          postSaveRun,
          ...(compatibility ? { compatibility } : {}),
        };
        assertHaBrowserContinuity(proof, predecessorManifestDigest);
        return proof;
      })().catch(async (error) => {
        const observed = transport.snapshot();
        if (error && typeof error === 'object' && Object.isExtensible(error))
          error.haBrowserObservation = {
            ...apiObservations,
            bound: !!observed,
            started: observed?.acceptedAt !== undefined,
            paused: observed?.pausedAt !== undefined,
            completed: observed?.completedAt !== undefined,
            invalidBinding: bindingFailure,
            sentRuns: observed?.sentRuns ?? 0,
            sentResumes: observed?.sentResumes ?? 0,
            readySockets: [...sockets.values()].filter((s) => !s.closed && s.ready).length,
            recordings: recordings.length,
          };
        await capture('execution-failed').catch(() => {});
        throw error;
      }));
    return {
      runtime,
      capture,
      async resumeAfterFrontendReplacement(before, { replacedProxy } = {}) {
        assert.equal(resumedAfterFrontend, false);
        assert.ok(Array.isArray(before), 'frontend replacement requires the original workload inventory');
        try {
          // An external gateway may keep the API socket unchanged when only
          // web pods are replaced. Never force a healthy observer to reconnect.
          await checkHaBrowserAction(page, 'resume-accepted-run', () =>
            resume(replacedProxy ?? before.some((p) => p.metadata.labels?.['app.kubernetes.io/component'] === 'proxy')),
          );
        } catch (error) {
          await capture('resume-failed').catch(() => {});
          throw error;
        }
        resumedAfterFrontend = true;
      },
      finishExecution,
      async finish(before, { frontendReplacement = true } = {}) {
        const execution = await finishExecution();
        const ids = execution.recordingIds;
        const executionOwners = assertHaBrowserOwners(
          before,
          await gate.pods(),
          execution.acceptedRun,
          execution.postSaveRun,
        );
        await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
        const modal = page.getByTestId('run-recordings-modal');
        await expect(modal).toBeVisible();
        await selectHaBrowserRecordingWorkflow(page, marker, expect);
        const row = modal.locator(`[data-recording-id="${ids[1]}"]`);
        await expect(row).toBeVisible({ timeout: 30_000 });
        await row.locator('.run-recordings-run-title').click();
        await expect(modal).toHaveCount(0, { timeout: 90_000 });
        // Opening a recording loads an observational replay project; it does
        // not execute playback automatically. Exercise the existing UI action.
        await iframe.getByRole('button', { name: 'Play Recording', exact: true }).click();
        await expect(result).toHaveClass(/success/, { timeout: 90_000 });
        await result.locator('.node-output').hover();
        await result.locator('.expand-button').click();
        await expect(iframe.getByTestId('fullscreen-output-modal')).toContainText(edited);
        await iframe.locator('body').press('Escape');
        assert.equal(recordings.length, 2, 'observational playback must not submit a third live run');
        await ensureHaBrowserActionsVisible(page);
        await page.getByRole('button', { name: 'Run statistics', exact: true }).click();
        await page.getByRole('dialog', { name: 'Run statistics', exact: true }).waitFor({ timeout: 90_000 });
        assert.equal(await page.evaluate(() => window.__haBrowserContinuity), token);
        assertHaBrowserContinuity({ ...execution, reloads, iframeReloads }, predecessorManifestDigest);
        const pinned = await context.newPage();
        await pinned.goto(`${baseUrl}/?editor&webBuild=${originalBuild}`, { waitUntil: 'domcontentloaded' });
        assert.equal(await pinned.locator('meta[name="rivet-web-build"]').getAttribute('content'), originalBuild);
        // A fresh load obtains the current build independently of the old tab.
        const fresh = await context.newPage();
        await fresh.goto(baseUrl, { waitUntil: 'domcontentloaded' });
        await ensureHaBrowserActionsVisible(fresh);
        const candidateBuild = await fresh.locator('meta[name="rivet-web-build"]').getAttribute('content');
        assert.match(candidateBuild ?? '', /^[a-f0-9]{64}$/);
        if (execution.compatibility) assert.equal(candidateBuild, execution.compatibility.refreshedBuild);
        const pods = JSON.parse(
          (
            await gate.kubectl(
              [
                '-n',
                gate.config.namespace,
                'get',
                'pods',
                '-l',
                `app.kubernetes.io/instance=${gate.config.release},app.kubernetes.io/component=web`,
                '-o',
                'json',
              ],
              { capture: true },
            )
          ).stdout,
        ).items;
        assertHaBrowserWebPods(before, pods, frontendReplacement);
        assert.deepEqual(failedAssets, []);
        assert.deepEqual(errors, []);
        await page.screenshot({ path: path.join(gate.config.artifactsDir, `ha-browser-${label}.png`) });
        return {
          runtime,
          passed: true,
          originalBuild,
          candidateBuild,
          reloads,
          iframeReloads,
          lazyScreen: true,
          pinnedEditor: true,
          oldWebPodsRemoved: frontendReplacement,
          unsavedEdit: true,
          savedByCandidate: true,
          newRun: true,
          outputs: true,
          acceptedRun: execution.acceptedRun,
          postSaveRun: execution.postSaveRun,
          executionOwners,
          recordingOpened: true,
          recordingIds: ids,
          pausedAcrossFrontendReplacement: frontendReplacement,
          ...(execution.compatibility ? { compatibility: execution.compatibility } : {}),
        };
      },
      close,
    };
  } catch (error) {
    const observed = transport.snapshot();
    if (error && typeof error === 'object' && Object.isExtensible(error))
      error.haBrowserObservation = {
        bound: !!observed,
        started: observed?.acceptedAt !== undefined,
        paused: observed?.pausedAt !== undefined,
        completed: observed?.completedAt !== undefined,
        invalidBinding: bindingFailure,
        sentRuns: observed?.sentRuns ?? 0,
        sentResumes: observed?.sentResumes ?? 0,
      };
    try {
      await close();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'Browser setup and settlement failed', { cause: error });
    }
    throw error;
  }
}
