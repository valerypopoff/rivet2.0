import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type * as WebSocketModule from 'ws';
import { startAsyncWorkflowProcess } from '../../studio-server-api/src/tests/helpers/workflow-async-process';
import { listenTestServer } from '../../studio-server-api/src/tests/helpers/http-server-harness';
import { startManagedApiStorage } from '../../studio-server-api/src/tests/helpers/managed-api-storage';
import {
  connectWebSocket,
  closeWebSocket,
  waitForWebSocketMessages,
  type WebSocketMessage,
} from '../../studio-server-api/src/tests/helpers/websocket-harness';
import { extractWebAppRevisionKey } from '../../studio-server-api/src/tests/helpers/workflow-web-app-fixtures';
import type { WorkflowRunStatisticsTarget } from '../../studio-server-shared/workflow-recording-types';
import { authenticateIfNeeded, waitForDashboardReady } from './helpers/hostedEditorObserve';

type CostProject = { workflowId: string; endpointName: string; relativePath: string };

const { createCostProviderServer } = createRequire(import.meta.url)(
  '../../studio-server-api/src/tests/helpers/cost-provider.cjs',
);
// Keep socket construction on the owning API's declared ws dependency.
const { WebSocket: DebuggerSocket } = createRequire(
  new URL('../../studio-server-api/src/ha-latest-relay.ts', import.meta.url),
)('ws') as typeof WebSocketModule;

// Keep accepted HTTP reads alive until they settle, while letting Playwright
// discard canceled browser routes instead of waiting for an unreported result.
async function installCostApiProxy(page: Page, baseUrl: string, proxyToken?: string) {
  const pending = new Set<Promise<void>>();
  const failures: unknown[] = [];
  let retiring = false;
  await page.route('**/api/**', (route) => {
    const work = (async () => {
      const request = route.request();
      const url = new URL(request.url());
      if (!url.pathname.startsWith('/api/')) return route.fallback();
      const options = {
        url: `${baseUrl}${url.pathname}${url.search}`,
        headers: { ...request.headers(), ...(proxyToken ? { 'x-rivet-proxy-auth': proxyToken } : {}) },
      };
      if (request.headers().accept === 'text/event-stream') return route.continue(options);
      await route.fulfill({ response: await route.fetch(options) });
    })();
    const settled = work
      .catch((error) => {
        if (retiring && /Route is already handled|Target page, context or browser has been closed/.test(String(error)))
          return;
        failures.push(error);
      })
      .finally(() => pending.delete(settled));
    pending.add(settled);
    // Propagate into Playwright so its internal handler can settle on error.
    // Returning successfully after a failed fulfill leaves that handler waiting.
    return work;
  });
  return async () => {
    retiring = true;
    try {
      if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
    } finally {
      if (!page.isClosed()) await page.close();
      while (pending.size) await Promise.all(pending);
    }
    if (failures.length) throw new AggregateError(failures, 'Cost fixture API proxy failed');
  };
}

test('cost API proxy settles an in-flight read after closing the browser page', async ({ page }) => {
  let release!: () => void;
  let received!: () => void;
  let requests = 0;
  const responseReady = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requestReceived = new Promise<void>((resolve) => {
    received = resolve;
  });
  const server = await listenTestServer(
    createServer(async (_request, response) => {
      requests++;
      received();
      await responseReady;
      response.setHeader('content-type', 'application/json');
      response.end('{}');
    }),
  );
  const retire = await installCostApiProxy(page, server.baseUrl);
  try {
    await page.evaluate(() => {
      void fetch('http://127.0.0.1:18080/api/cost-fixture').catch(() => {});
    });
    await requestReceived;
    const closed = page.waitForEvent('close');
    const retirement = retire();
    await closed;
    release();
    await retirement;
    expect(requests).toBe(1);
  } finally {
    release();
    await server.close();
  }
});

test('real bundle costs survive recording, failed background work and a statistics UI reload', async ({ page }) => {
  test.setTimeout(180_000);
  const configured = process.env.RIVET_TEST_COST_PROVIDER_URL?.trim() || undefined;
  if (configured) {
    const url = new URL(configured);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('Cost fixture must remain local');
  }
  const provider = configured ? undefined : await listenTestServer(createCostProviderServer());
  const providerUrl = configured ?? provider!.baseUrl;
  let storage: Awaited<ReturnType<typeof startManagedApiStorage>>;
  try {
    const reset = await page.request.post(`${providerUrl}/__reset`);
    expect(reset.ok()).toBe(true);
    storage = await startManagedApiStorage('cost-recordings', 'tenant/cost/');
  } catch (error) {
    await provider?.close();
    throw error;
  }
  const api = await startAsyncWorkflowProcess({
    apiProfile: 'control',
    costProviderUrl: providerUrl,
    storage: storage.settings,
  }).catch(async (error) => {
    await provider?.close();
    await storage.close();
    throw error;
  });
  let executionApi: Awaited<ReturnType<typeof startAsyncWorkflowProcess>> | undefined;
  let retireProxy: (() => Promise<void>) | undefined;
  try {
    // Match production ownership and prepare each pool independently on the
    // shared test runner. Statistics/latest use control; published work uses
    // the separate execution API with its real enforced admission policy.
    executionApi = await startAsyncWorkflowProcess({
      apiProfile: 'execution',
      costProviderUrl: providerUrl,
      storage: storage.settings,
      maxActiveRuns: 1,
      endpointName: 'cost-execution-fixture',
      projectName: 'Cost execution fixture',
    });
    const fixture = await api.command<CostProject>('seed-cost');
    const proxyToken = createHash('sha256').update('async-fixture-key:proxy-auth').digest('hex');
    retireProxy = await installCostApiProxy(page, api.baseUrl, proxyToken);
    const query = {
      target: { surface: 'endpoint', workflowId: fixture.workflowId },
      period: { from: new Date(Date.now() - 60_000).toISOString(), to: new Date(Date.now() + 180_000).toISOString() },
      runKind: 'published',
      includeFailed: true,
      includeWarnings: true,
    };
    const statistics = async (target?: WorkflowRunStatisticsTarget) => {
      const response = await page.request.post(`${api.baseUrl}/api/workflows/run-statistics/query`, {
        headers: { 'x-rivet-proxy-auth': proxyToken },
        data: { ...query, target: target ?? query.target },
      });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    for (const [index, model] of ['jev-1.14.0', 'unpriced-fixture', 'fixture-denied'].entries()) {
      const response = await page.request.post(`${executionApi.baseUrl}/workflows/${fixture.endpointName}`, {
        data: { model, questions: { questionId: 'q', type: 'noul', instructions: 'Check fixture' }, state: '' },
      });
      expect(response.ok(), await response.text()).toBe(true);
      // A foreground response is not final accounting. Wait for the root recording.
      await expect
        .poll(async () => {
          const result = await statistics();
          return result.cost.completeCount + result.cost.partialCount + result.cost.unknownCount;
        })
        .toBe(index + 1);
    }
    const result = await statistics();
    expect(result.cost).toMatchObject({ completeCount: 1, partialCount: 2, unknownCount: 0 });
    expect(result.currentStatusCounts).toMatchObject({ succeeded: 2, failed: 1 });
    expect(result.current.runCount).toBe(3);
    expect(result.cost.knownCostUsd).toBeCloseTo(0.004 * 3 + 0.000042 * 5, 12);
    expect(result.cost.averageCompleteCostUsd).toBeCloseTo(0.004 + 0.000042 * 3, 12);
    const requests = await (await page.request.get(`${providerUrl}/__requests`)).json();
    expect(requests.filter((request: { model: string }) => request.model === 'jev-1.14.0')).toHaveLength(5);
    expect(requests.filter((request: { model: string }) => request.model === 'unpriced-fixture')).toHaveLength(2);
    expect(requests.filter((request: { model: string }) => request.model === 'fixture-denied')).toHaveLength(1);
    expect(requests.filter((request: { kind?: string }) => request.kind === 'llm')).toHaveLength(3);
    expect(
      requests.filter((request: { kind?: string; stream?: boolean }) => request.kind === 'llm' && request.stream),
    ).toHaveLength(3);
    for (let pass = 0; pass < 2; pass++) {
      await page.goto('/');
      await authenticateIfNeeded(page);
      await waitForDashboardReady(page);
      await page.getByRole('button', { name: 'Run statistics', exact: true }).click();
      const modal = page.getByTestId('run-statistics-modal');
      const cost = modal.getByRole('region', { name: 'Cost statistics' });
      await expect(modal.locator('.run-statistics-period-label')).toHaveText(/^2 runs, .+ to .+$/);
      await expect(cost).toContainText(/0[.,]008168/);
      await expect(cost).toContainText('Cost over time');
      await expect(cost.locator('.recharts-legend-item-text')).toHaveText([
        'Average per complete run',
        'Known subtotal',
      ]);
      await expect(cost.locator('.recharts-line')).toHaveCount(2);
      await modal.getByLabel('Include failed runs').check();
      await expect(modal.locator('.run-statistics-period-label')).toHaveText(/^3 runs, .+ to .+$/);
      await expect(cost).toContainText(/0[.,]01221/);
      await expect(
        modal.getByRole('region', { name: 'Run outcomes' }).locator('.failed .run-statistics-outcome-count'),
      ).toHaveText('1 run');
    }
    // Browsing/reloading presentation must never re-execute provider calls.
    expect(await (await page.request.get(`${providerUrl}/__requests`)).json()).toEqual(requests);

    // The same mixed-model bundle is also a real published web-app action.
    const html = await (await page.request.get(`${executionApi.baseUrl}/apps/cost-app`)).text();
    const revisionKey = extractWebAppRevisionKey(html);
    const request = {
      model: 'jev-1.14.0',
      questions: { questionId: 'q', type: 'noul', instructions: 'Check fixture' },
      state: '',
    };
    const http = await page.request.post(`${executionApi.baseUrl}/apps/cost-app/actions/run`, {
      data: { componentId: 'cost-run', revisionKey, state: { request } },
    });
    expect(http.ok(), await http.text()).toBe(true);
    const target: WorkflowRunStatisticsTarget = {
      surface: 'web_app',
      workflowId: fixture.workflowId,
      uiGraphId: 'cost-ui',
      componentId: 'cost-run',
    };
    await expect.poll(async () => (await statistics(target)).cost.completeCount).toBe(1);

    for (const cancelled of [false, true]) {
      const socket = await connectWebSocket(
        `${executionApi.baseUrl.replace('http:', 'ws:')}/apps/cost-app/actions/ws`,
        {
          headers: { origin: executionApi.baseUrl },
        },
      );
      const parser = (raw: { toString(): string }) => {
        const data = JSON.parse(raw.toString());
        return { message: data.type as string, data };
      };
      try {
        const ready = waitForWebSocketMessages(socket, ['server.ready'], { parser });
        socket.send(JSON.stringify({ type: 'client.hello', protocolVersion: 1 }));
        await ready;
        const accepted = waitForWebSocketMessages(socket, ['action.accepted'], { parser });
        const terminal = waitForWebSocketMessages(socket, [cancelled ? 'action.cancelled' : 'action.completed'], {
          parser,
        });
        socket.send(
          JSON.stringify({
            type: 'action.start',
            requestId: `cost-${cancelled}`,
            revisionKey,
            componentId: 'cost-run',
            state: { request: { ...request, model: cancelled ? 'fixture-hold' : request.model } },
          }),
        );
        const acceptedMessages = await accepted;
        if (cancelled) {
          await expect
            .poll(async () => {
              const calls = await (await page.request.get(`${providerUrl}/__requests`)).json();
              return calls.filter((call: { model: string }) => call.model === 'fixture-hold').length;
            })
            .toBe(1);
          // The root LLM + Decision AI calls are already paid; the child is still in HTTP.
          socket.send(
            JSON.stringify({ type: 'action.cancel', runId: (acceptedMessages[0]!.data as { runId: string }).runId }),
          );
        }
        await terminal;
      } finally {
        closeWebSocket(socket);
      }
      await expect.poll(async () => (await statistics(target)).cost.runCount).toBe(cancelled ? 3 : 2);
    }
    const webCost = await statistics(target);
    expect(webCost.currentStatusCounts).toMatchObject({ succeeded: 2, failed: 1 });
    expect(webCost.cost).toMatchObject({ completeCount: 2, partialCount: 1, unknownCount: 0 });
    expect(webCost.cost.knownCostUsd).toBeCloseTo(3 * 0.004 + 7 * 0.000042, 12);
    expect(webCost.cost.averageCompleteCostUsd).toBeCloseTo(0.004 + 3 * 0.000042, 12);
    // The same real runtime/storage pipeline must respect authored prices,
    // including a custom child model and an LLM provider that reports a different USD cost.
    const priced = await api.command<CostProject>('seed-cost-priced');
    const pricedResponse = await page.request.post(`${executionApi.baseUrl}/workflows/${priced.endpointName}`, {
      data: { ...request, model: 'unpriced-fixture' },
    });
    expect(pricedResponse.ok(), await pricedResponse.text()).toBe(true);
    const pricedTarget: WorkflowRunStatisticsTarget = { surface: 'endpoint', workflowId: priced.workflowId };
    await expect.poll(async () => (await statistics(pricedTarget)).cost.completeCount).toBe(1);
    const pricedCost = (await statistics(pricedTarget)).cost;
    expect(pricedCost.knownCostUsd).toBeCloseTo(0.009068, 12);
    expect(pricedCost).toMatchObject({ completeCount: 1, partialCount: 0, unknownCount: 0 });
    await page.goto('/');
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    await page.getByRole('button', { name: 'Run statistics', exact: true }).click();
    const pricedModal = page.getByTestId('run-statistics-modal');
    await expect(pricedModal.locator('.run-statistics-target-select__control')).toContainText(priced.endpointName);
    await expect(pricedModal.locator('.run-statistics-period-label')).toHaveText(/^1 run, .+ to .+$/);
    await expect(pricedModal.getByRole('region', { name: 'Cost statistics' })).toContainText(/0[.,]009068/);

    // Exercise nonzero LLM + Decision AI accounting through the managed latest
    // route with shared observers. A zero-cost graph alone cannot prove that
    // fan-out/replay leaves physical provider attempts and persisted totals alone.
    const observers: WebSocketModule.WebSocket[] = [];
    let observations: Promise<WebSocketMessage[][]> | undefined;
    const observe = () => {
      const socket = new DebuggerSocket(`${api.baseUrl.replace('http:', 'ws:')}/ws/latest-debugger@cost_01`, {
        headers: { 'x-rivet-proxy-auth': proxyToken },
      });
      observers.push(socket);
      return socket;
    };
    const parseDebuggerFrame = (raw: WebSocketModule.RawData) => JSON.parse(raw.toString());
    const latestStatistics = async () => {
      const response = await page.request.post(`${api.baseUrl}/api/workflows/run-statistics/query`, {
        headers: { 'x-rivet-proxy-auth': proxyToken },
        data: { ...query, target: pricedTarget, runKind: 'latest' },
      });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    try {
      await Promise.all([observe(), observe()].map((socket) => waitForWebSocketMessages(socket, ['latest-session'])));
      observations = Promise.all(
        observers.map((socket) =>
          waitForWebSocketMessages(socket, ['start', 'done', 'latest-settled'], { parser: parseDebuggerFrame }),
        ),
      );
      // Observe rejection immediately even if the HTTP request/assertion fails
      // before its normal await. Normal execution still requires all frames.
      void observations.catch(() => {});
      const callsBefore = await (await page.request.get(`${providerUrl}/__requests`)).json();
      const latestResponse = await page.request.post(`${api.baseUrl}/workflows-latest/${priced.endpointName}@cost_01`, {
        data: { ...request, model: 'unpriced-fixture' },
      });
      expect(latestResponse.ok(), await latestResponse.text()).toBe(true);
      const streams = await observations;
      const start = streams[0]!.find((frame) => frame.message === 'start');
      expect(start).toMatchObject({ rivetScope: { channel: 'cost_01', projectId: priced.workflowId } });
      await expect.poll(async () => (await latestStatistics()).cost.runCount).toBe(1);
      const latestCost = (await latestStatistics()).cost;
      expect(latestCost).toMatchObject({ completeCount: 1, partialCount: 0, unknownCount: 0 });
      expect(latestCost.knownCostUsd).toBeCloseTo(0.009068, 12);
      const callsAfter = await (await page.request.get(`${providerUrl}/__requests`)).json();
      const newCalls = callsAfter.slice(callsBefore.length);
      expect(newCalls).toHaveLength(4); // One root LLM call plus Decision AI in A, B and C.
      expect(newCalls.filter((call: { kind?: string }) => call.kind === 'llm')).toHaveLength(1);
      const replay = await waitForWebSocketMessages(observe(), ['start', 'done', 'latest-settled'], {
        parser: parseDebuggerFrame,
      });
      for (const message of ['start', 'done', 'latest-settled']) {
        const live = streams[0]!.find((frame) => frame.message === message);
        expect(live).toBeDefined();
        expect(live).not.toHaveProperty('rivetHistory');
        expect(streams[1]!.find((frame) => frame.message === message)).toEqual(live);
        // Delivery provenance changes on replay, not execution identity or payload.
        expect(replay.find((frame) => frame.message === message)).toEqual({ ...live, rivetHistory: true });
      }
      expect((await latestStatistics()).cost).toEqual(latestCost);
      expect(await (await page.request.get(`${providerUrl}/__requests`)).json()).toEqual(callsAfter);
      expect((await statistics(pricedTarget)).cost, 'latest channels do not alter published totals').toEqual(
        pricedCost,
      );
    } finally {
      observers.forEach(closeWebSocket);
      await observations?.catch(() => {}); // Settle owned waiters without replacing the primary failure.
    }

    // Retire the first project's endpoint and reassign its name to the second project.
    const headers = { 'x-rivet-proxy-auth': proxyToken };
    const projectsUrl = `${api.baseUrl}/api/workflows/projects`;
    for (const [action, project] of [
      ['unpublish', fixture],
      ['publish', priced],
    ] as const) {
      const review = await page.request.get(`${projectsUrl}/web-apps`, {
        headers,
        params: { relativePath: project.relativePath },
      });
      expect(review.ok(), await review.text()).toBe(true);
      const snapshot = await review.json();
      const change = await page.request.post(`${projectsUrl}/${action}`, {
        headers,
        data: {
          relativePath: project.relativePath,
          preconditions: {
            expectedProjectId: project.workflowId,
            expectedPublicationVersion: snapshot.publicationVersion,
            expectedDraftRevisionId: snapshot.draftRevisionId,
          },
          ...(action === 'publish' ? { settings: { endpointName: fixture.endpointName } } : {}),
        },
      });
      expect(change.ok(), await change.text()).toBe(true);
    }
    const replacement = await page.request.post(`${executionApi.baseUrl}/workflows/${fixture.endpointName}`, {
      data: { ...request, model: 'unpriced-fixture' },
    });
    expect(replacement.ok(), await replacement.text()).toBe(true);
    await expect.poll(async () => (await statistics(pricedTarget)).current.runCount).toBe(2);
    expect((await statistics()).current.runCount).toBe(3);
    const combined = await statistics({ surface: 'endpoint', endpointName: fixture.endpointName });
    expect(combined.current.runCount).toBe(4);
    expect(combined.cost.knownCostUsd).toBeCloseTo(result.cost.knownCostUsd + pricedCost.knownCostUsd, 12);
    const legacyCatalog = await page.request.get(
      `${api.baseUrl}/api/workflows/run-statistics/targets?surface=endpoint`,
      {
        headers,
      },
    );
    expect(legacyCatalog.ok(), await legacyCatalog.text()).toBe(true);
    expect((await legacyCatalog.json()).targets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: query.target }),
        expect.objectContaining({ target: pricedTarget }),
      ]),
    );
    const ambiguous = await page.request.post(`${api.baseUrl}/api/workflows/run-statistics/query`, {
      headers,
      data: { ...query, target: { ...query.target, endpointName: fixture.endpointName } },
    });
    expect(ambiguous.status()).toBe(400);

    await pricedModal.getByRole('button', { name: 'Close run statistics' }).click();
    await page.getByRole('button', { name: 'Run statistics', exact: true }).click();
    await expect(pricedModal.locator('.run-statistics-target-select__control')).toContainText(fixture.endpointName);
    await pricedModal.getByLabel('Include failed runs').check();
    await expect(pricedModal.locator('.run-statistics-period-label')).toHaveText(/^4 runs, .+ to .+$/);
    await pricedModal.getByRole('button', { name: 'Projects' }).click();
    await expect(pricedModal.locator('.run-statistics-target-select__control')).toContainText('Cost root priced');
    await expect(pricedModal.locator('.run-statistics-period-label')).toHaveText(/^2 runs, .+ to .+$/);
  } catch (error) {
    await test.info().attach('owned-api-log', { body: api.logs, contentType: 'text/plain' });
    if (executionApi)
      await test.info().attach('owned-execution-api-log', { body: executionApi.logs, contentType: 'text/plain' });
    throw error;
  } finally {
    try {
      if (retireProxy) await retireProxy();
      else if (!page.isClosed()) await page.close();
    } finally {
      try {
        try {
          await executionApi?.close();
        } finally {
          await api.close();
        }
      } finally {
        try {
          await provider?.close();
        } finally {
          await storage.close();
        }
      }
    }
  }
});
