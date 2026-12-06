import { expect, test } from '@playwright/test';
import { serializeProject, ExecutorReliableInbox, type Project } from '@valerypopoff/rivet2-core';
import { createHaBrowserRunObserver } from '../../../deploy/studio-server/scripts/lib/ha-browser-transport.mjs';
import { assertDistinctHaBrowserRuns } from '../../../deploy/studio-server/scripts/lib/ha-browser-compatibility.mjs';
import { mockHostedEditorBootstrap, waitForDashboardReady } from './helpers/hostedEditorObserve';
import { retainedExecutor } from '../../node/test/fixtures/retainedExecutor';
import type { WorkflowTreeResponse } from '../../studio-server-shared/workflow-types';
import {
  saveHaBrowserProject,
  reloadSavedHaBrowserProject,
} from '../../../deploy/studio-server/scripts/lib/ha-browser-probe.mjs';
import {
  checkHaBrowserAction,
  observeHaBrowserControls,
} from '../../../deploy/studio-server/scripts/lib/ha-browser-actions.mjs';

for (const reload of [false, true]) {
  test(`retained Server run resumes, saves and runs again after owner retirement (${reload ? 'explicit saved-project reload' : 'automatic reconnection'})`, async ({
    page,
    baseURL,
  }) => {
    const executor = await retainedExecutor();
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.context().grantPermissions(['local-network-access'], { origin: executor.origin });
    const observer = createHaBrowserRunObserver({
      createReliableInbox: (expired) => new ExecutorReliableInbox(expired),
    });
    const sockets = new Set<ReturnType<typeof observer.open>>();
    page.on('websocket', (socket) => {
      if (!socket.url().includes('/ws/executor/owner/')) return;
      const state = observer.open();
      sockets.add(state);
      socket.on('framesent', (frame) => {
        if (String(frame.payload).startsWith('{')) observer.sent(state, JSON.parse(String(frame.payload)));
      });
      socket.on('framereceived', (frame) => {
        if (String(frame.payload).startsWith('{')) observer.receive(state, JSON.parse(String(frame.payload)));
      });
      socket.on('close', () => {
        observer.close(state);
        sockets.delete(state);
      });
    });
    const name = 'Retained Server diagnostic',
      path = '/workflows/retained-server.rivet-project';
    const project = {
      metadata: { id: 'retained-server', title: name, mainGraphId: 'main' },
      plugins: [],
      references: [],
      graphs: {
        main: {
          metadata: { id: 'main', name: 'Main Graph' },
          nodes: [
            {
              id: 'value',
              type: 'text',
              title: 'Retained value',
              visualData: { x: 100, y: 120 },
              data: { text: 'Original retained value' },
            },
            {
              id: 'delay',
              type: 'delay',
              title: 'Delay',
              visualData: { x: 450, y: 120 },
              data: { delay: 2500, useDelayInput: false },
            },
            {
              id: 'result',
              type: 'graphOutput',
              title: 'Result',
              visualData: { x: 800, y: 120 },
              data: { id: 'result', dataType: 'string' },
            },
          ],
          connections: [
            { outputNodeId: 'value', outputId: 'output', inputNodeId: 'delay', inputId: 'input1' },
            { outputNodeId: 'delay', outputId: 'output1', inputNodeId: 'result', inputId: 'value' },
          ],
        },
      },
    } as unknown as Project;
    let contents = serializeProject(project),
      revision = 0,
      currentOwner = 'original';
    let discoveryUnavailable = false,
      failedDiscoveries = 0;
    let releaseDiscovery!: () => void;
    const discoveryBarrier = new Promise<void>((resolve) => {
      releaseDiscovery = resolve;
    });
    const recordings: unknown[] = [];
    await page.addInitScript(() =>
      localStorage.setItem('recoil-persist', JSON.stringify({ defaultExecutor: 'nodejs', recordExecutions: true })),
    );
    await page.route(`${executor.origin}/**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 503, json: { error: 'No ambient API' } });
      const response = await route.fetch({ url: new URL(url.pathname + url.search, baseURL).href });
      if (route.request().isNavigationRequest() && response.headers()['content-type']?.includes('text/html')) {
        // Vite preview has no build stamp; the production web server supplies
        // it to both shell and editor documents. Model that boundary here.
        const build = url.searchParams.get('webBuild') ?? (currentOwner === 'original' ? 'a' : 'b').repeat(64);
        return route.fulfill({
          response,
          body: (await response.text()).replace('<head>', `<head><meta name="rivet-web-build" content="${build}">`),
        });
      }
      return route.fulfill({ response });
    });
    await mockHostedEditorBootstrap(page);
    await page.route('**/api/config', async (route) => {
      if (discoveryUnavailable) {
        failedDiscoveries++;
        await discoveryBarrier;
        return route.fulfill({ status: 503, json: { error: 'Controlled backend replacement' } });
      }
      return route.fulfill({
        json: {
          executorWsUrl: `${executor.origin.replace('http:', 'ws:')}/ws/executor/owner/${currentOwner}`,
          executorWsUrlIsOverride: false,
          remoteDebuggerDefaultWs: '',
        },
      });
    });
    await page.route('**/api/workflows/tree', (route) =>
      route.fulfill({
        json: {
          root: '/workflows',
          sync: { epoch: 'retained-server', revision },
          folders: [],
          projects: [
            {
              id: 'retained-server',
              name,
              fileName: 'retained-server.rivet-project',
              relativePath: 'retained-server.rivet-project',
              absolutePath: path,
              updatedAt: '2026-12-06T00:00:00Z',
              settings: { status: 'unpublished', endpointName: '', publishedWebApps: [] },
            },
          ],
        } satisfies WorkflowTreeResponse,
      }),
    );
    await page.route('**/api/projects/load', (route) =>
      route.fulfill({ json: { contents, datasetsContents: null, revisionId: String(revision) } }),
    );
    await page.route('**/api/projects/save', (route) => {
      const data = route.request().postDataJSON();
      expect(data.path).toBe(path);
      contents = data.contents;
      revision++;
      return route.fulfill({ json: { path, revisionId: String(revision) } });
    });
    await page.route('**/api/workflows/local-editor-recordings**', (route) => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { supported: true } });
      recordings.push(route.request().postDataJSON());
      return route.fulfill({
        status: 201,
        json: { availability: 'available', recordingId: `recording-${recordings.length}` },
      });
    });
    try {
      await page.goto(executor.origin);
      await waitForDashboardReady(page);
      let shellReloads = 0,
        editorReloads = 0;
      page.on('framenavigated', (frame) => {
        if (frame === page.mainFrame()) shellReloads++;
        else if (frame.parentFrame() === page.mainFrame() && frame.url() !== 'about:blank') editorReloads++;
      });
      await page.locator('.project-row').filter({ hasText: name }).dblclick();
      const editor = page.frameLocator('iframe.dashboard-editor-frame');
      const run = editor.locator('.run-button button').first();
      await expect(run).toBeEnabled();
      const value = editor.locator('.node[data-nodeid="value"]');
      await run.click();
      await expect.poll(() => executor.runs.length).toBe(1);
      await expect(value).toHaveClass(/success/);
      await editor.locator('.pause-button button').click();
      await expect(editor.locator('.pause-button')).toHaveClass(/paused/);
      await expect.poll(() => observer.accepted()).toBe(true);
      await value.locator('.edit-button').dispatchEvent('click');
      const text = editor.locator('.monaco-editor textarea').first();
      await text.press('ControlOrMeta+A');
      await page.keyboard.insertText('Edited retained value');
      await text.press('Escape');
      await expect(editor.locator('.projects-container .project.active.has-unsaved-changes')).toBeVisible();
      executor.original.disconnect();
      await expect.poll(() => observer.ready(sockets, { replacedProxy: true })).toBe(true);
      await expect(editor.locator('.pause-button button')).toBeEnabled();
      await expect(editor.locator('.pause-button')).toHaveClass(/paused/);
      currentOwner = 'replacement';
      discoveryUnavailable = true;
      executor.original.retire();
      observer.click(sockets, { replacedProxy: true });
      await checkHaBrowserAction(page, 'resume-accepted-run', () => editor.locator('.pause-button button').click());
      await expect.poll(() => recordings.length).toBe(1);
      observer.assertResumed();
      observer.assertOutput({
        result: { type: 'string', value: 'Original retained value' },
        cost: { type: 'number', value: 0 },
      });
      await expect(run).not.toContainText('Abort');
      await expect.poll(() => failedDiscoveries).toBeGreaterThan(0);
      executor.original.removeAfterSettlement();
      await expect.poll(() => sockets.size).toBe(0);
      discoveryUnavailable = false; // Recovery is observed; no reload, force-click or hidden Run API.
      releaseDiscovery();
      await checkHaBrowserAction(page, 'verify-retained-edit', async () => {
        await value.locator('.edit-button').dispatchEvent('click');
        await expect(editor.locator('.monaco-editor .view-lines').first()).toContainText('Edited retained value');
        await editor.locator('.monaco-editor textarea').first().press('Escape');
      });
      await checkHaBrowserAction(page, 'save-retained-project', () => saveHaBrowserProject(page, name, expect));
      await expect.poll(() => revision).toBe(1);
      expect(contents).toContain('Edited retained value');
      if (reload) {
        expect(executor.runs).toHaveLength(1);
        expect(recordings).toHaveLength(1);
        await checkHaBrowserAction(page, 'reload-saved-legacy-project', () =>
          reloadSavedHaBrowserProject(page, name, expect),
        );
        await expect(value).toBeVisible();
        await value.locator('.edit-button').dispatchEvent('click');
        await expect(editor.locator('.monaco-editor .view-lines').first()).toContainText('Edited retained value');
        await editor.locator('.monaco-editor textarea').first().press('Escape');
        expect(executor.runs, 'Reload must not replay the completed run').toHaveLength(1);
        expect(recordings).toHaveLength(1);
      }
      const accepted = observer.nextRun();
      await checkHaBrowserAction(page, 'start-post-save-run', () => run.click({ timeout: 10000 }));
      await expect.poll(() => recordings.length).toBe(2);
      const next = observer.assertOutput({
        result: { type: 'string', value: 'Edited retained value' },
        cost: { type: 'number', value: 0 },
      });
      assertDistinctHaBrowserRuns(accepted, next);
      expect(shellReloads).toBe(reload ? 1 : 0);
      expect(editorReloads).toBe(reload ? 1 : 0);
      expect(executor.runs.map((r) => r.owner)).toEqual(['original', 'replacement']);
      expect(executor.runs.map((r) => r.output?.result)).toEqual([
        { type: 'string', value: 'Original retained value' },
        { type: 'string', value: 'Edited retained value' },
      ]);
      expect(executor.controls.filter((c) => c === 'resume')).toHaveLength(1);
      expect(new Set(executor.runs.map((r) => `${r.owner}:${r.requestId}`)).size).toBe(2);
      expect(executor.errors).toEqual([]);
      expect((await observeHaBrowserControls(page)).enabled).toBe(true);
    } catch (error) {
      await test.info().attach('focused-server-state', {
        contentType: 'application/json',
        body: JSON.stringify({
          controls: await observeHaBrowserControls(page),
          runs: executor.runs,
          errors: executor.errors.map(String),
          pageErrors,
          sent: executor.controls,
          wire: executor.wire,
        }),
      });
      await test.info().attach('focused-failure', { body: await page.screenshot(), contentType: 'image/png' });
      throw error;
    } finally {
      releaseDiscovery();
      await page.goto('about:blank');
      await executor.close();
    }
  });
}
