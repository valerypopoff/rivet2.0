import { expect, test } from '@playwright/test';
import { getUiFontScale, getUiFontSizeCssVariables } from '../../app/src/utils/uiFontSize';
import {
  createBuiltInRegistry,
  coreCreateProcessor,
  serializeProject,
  ExecutionRecorder,
  type GraphId,
  type ProjectId,
  type NodeId,
  type PortId,
  type Project,
} from '@valerypopoff/rivet2-core';
import { createChildPlaybackFixture } from '../../app/src/hooks/fixtures/childPlaybackRecording.js';
import { authenticateIfNeeded, mockHostedEditorBootstrap, waitForDashboardReady } from './helpers/hostedEditorObserve';
import type { WorkflowRecordingRunSummary } from '../../studio-server-shared/workflow-recording-types';
import { bindSharedReplayProjectId, serializeSharedReplayProject } from '@valerypopoff/rivet2-core/serialization';

function serializeReplayProject(project: Project): string {
  const serialized = serializeProject(project);
  if (typeof serialized !== 'string') throw new Error('Replay fixture must serialize to text');
  return serialized;
}

test('full output stays with its recording tab across playback, switching and close/reopen', async ({ page }) => {
  const ids = ['A', 'B', 'C'] as const;
  const replayTitle = (id: (typeof ids)[number]) => (id === 'A' ? 'Replay A' : 'Replay shared');
  let historyCompacted = false;
  const recordings = await Promise.all(
    ids.map(async (id) => {
      const registry = createBuiltInRegistry();
      const input = registry.createDynamic('graphInput');
      input.id = 'shared-recorded-input' as NodeId;
      input.data = { id: 'value', dataType: 'string' };
      input.visualData = { x: 100, y: 300, width: 260 };
      const text = registry.createDynamic('text');
      text.id = 'shared-recorded-node' as NodeId;
      text.title = 'Recorded text';
      text.visualData = { x: 100, y: 100, width: 260 };
      text.data = { text: '{{value}}' };
      const project: Project = {
        metadata: {
          id: 'original-project' as ProjectId,
          title: replayTitle(id),
          description: '',
          mainGraphId: 'shared-graph' as GraphId,
        },
        graphs: {
          ['shared-graph' as GraphId]: {
            metadata: { id: 'shared-graph' as GraphId, name: 'Recorded graph' },
            nodes: [input, text],
            connections: [
              { outputNodeId: input.id, outputId: 'data' as PortId, inputNodeId: text.id, inputId: 'value' as PortId },
            ],
          },
        },
        plugins: [],
      };
      const recorder = new ExecutionRecorder();
      const runner = coreCreateProcessor(project, { inputs: { value: `Output belonging to recording ${id}` } });
      recorder.record(runner.processor);
      try {
        await runner.run();
      } finally {
        runner.dispose();
      }
      return {
        sharedProject: bindSharedReplayProjectId(
          serializeSharedReplayProject(project, {}),
          project.metadata.id,
          `recording-${id}`,
        ),
        legacyProject:
          id === 'A'
            ? serializeReplayProject({ ...project, metadata: { ...project.metadata, id: 'legacy-id' as ProjectId } })
            : undefined,
        recording: recorder.serialize(),
      };
    }),
  );
  expect(recordings[1]!.sharedProject.replace('"recording-B"', '"recording-C"')).toBe(recordings[2]!.sharedProject);
  const runs: WorkflowRecordingRunSummary[] = ids.map((id) => ({
    id: `recording-${id}`,
    workflowId: 'original-workflow',
    createdAt: '2026-11-17T10:00:00Z',
    persistedAt: '2026-11-17T10:00:00Z',
    runKind: 'latest',
    status: 'succeeded',
    durationMs: 1,
    endpointNameAtExecution: `recording ${id}`,
    hasReplayDataset: false,
    recordingCompressedBytes: 10,
    recordingUncompressedBytes: 20,
    projectCompressedBytes: 10,
    projectUncompressedBytes: 20,
    datasetCompressedBytes: 0,
    datasetUncompressedBytes: 0,
  }));
  await page.addInitScript(() =>
    localStorage.setItem(
      'recoil-persist',
      JSON.stringify({
        defaultExecutor: 'browser',
        recordExecutions: false,
        settings: { recordingPlaybackLatency: 0 },
      }),
    ),
  );
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => route.fulfill({ status: 503, json: { error: 'No ambient API in playback fixture' } }),
  );
  await mockHostedEditorBootstrap(page);
  await page.route('**/api/workflows/tree', (route) =>
    route.fulfill({ json: { root: '/workflows', projects: [], folders: [], sync: { epoch: 'modal', revision: 0 } } }),
  );
  await page.route(/\/api\/workflows\/recordings\/workflows(?:\?.*)?$/, (route) =>
    route.fulfill({ json: { workflows: [], totals: { totalRuns: runs.length, failedRuns: 0, suspiciousRuns: 0 } } }),
  );
  await page.route('**/api/workflows/recordings/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/runs'))
      return route.fulfill({
        json: {
          workflowId: '',
          page: 1,
          pageSize: 20,
          totalRuns: runs.length,
          totalRunsExact: true,
          statusFilter: 'all',
          runs,
        },
      });
    const index = runs.findIndex((run) => path.startsWith(`/api/workflows/recordings/${run.id}/`));
    if (index === -1) return route.fallback();
    if (path.endsWith('/summary')) return route.fulfill({ json: runs[index] });
    if (path.endsWith('/recording'))
      return route.fulfill({ contentType: 'text/plain', body: recordings[index]!.recording });
    if (path.endsWith('/replay-project')) {
      const { sharedProject, legacyProject } = recordings[index]!;
      return route.fulfill({
        contentType: 'text/plain',
        body: historyCompacted ? sharedProject : legacyProject ?? sharedProject,
      });
    }
    if (path.endsWith('/replay-dataset')) return route.fulfill({ status: 404, json: { error: 'No replay dataset' } });
    return route.fallback();
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);
  const editor = page.frameLocator('iframe.dashboard-editor-frame');
  const modal = editor.getByTestId('fullscreen-output-modal');
  const openRecording = async (id: (typeof ids)[number]) => {
    await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
    const browser = page.getByTestId('run-recordings-modal');
    await browser.locator(`[data-recording-id="recording-${id}"]`).locator('.run-recordings-run-open-button').click();
    await expect(browser).toBeHidden();
    await expect(editor.locator('.projects .project.active')).toContainText(replayTitle(id));
  };
  const playAndExpand = async (id: string) => {
    await editor.getByRole('button', { name: 'Play Recording', exact: true }).click();
    const output = editor.locator('.node[data-nodeid="shared-recorded-node"] .node-output');
    await expect(output).toContainText(`Output belonging to recording ${id}`);
    await output.hover();
    await output.locator('.expand-button').click();
    await expect(modal).toContainText(`Output belonging to recording ${id}`);
  };
  await openRecording('A');
  await playAndExpand('A');
  historyCompacted = true;
  await modal.locator('.search-input').fill('belonging');
  await openRecording('B');
  await expect(modal).toHaveCount(0);
  await playAndExpand('B');
  await expect(modal.locator('.search-input')).toHaveValue('');
  await openRecording('A');
  await expect(modal).toContainText('Output belonging to recording A');
  await expect(modal).not.toContainText('Output belonging to recording B');
  await openRecording('B');
  await expect(modal).toContainText('Output belonging to recording B');
  await openRecording('C');
  await expect(modal).toHaveCount(0);
  await playAndExpand('C');
  await expect(editor.locator('.projects .project').filter({ hasText: 'Replay shared' })).toHaveCount(2);
  await openRecording('B');
  await expect(modal).toContainText('Output belonging to recording B');
  await modal.press('Escape');
  await expect(modal).toHaveCount(0);
  await openRecording('A');
  await expect(modal).toContainText('Output belonging to recording A');
  await openRecording('B');
  await expect(modal).toHaveCount(0);
  const inactiveA = editor.locator('.projects .project').filter({ hasText: 'Replay A' });
  await inactiveA.hover();
  await expect(inactiveA.locator('.close-project')).toBeVisible();
  await inactiveA.locator('.close-project').click();
  await expect(inactiveA).toHaveCount(0);
  await openRecording('A');
  await expect(modal).toHaveCount(0);
  await playAndExpand('A');
  expect(errors).toEqual([]);
});

for (const kind of ['child', 'nested child', 'legacy child', 'root', 'prompt child'] as const) {
  test(`Run recordings: repeated ${kind} playback replaces display history without changing the artifact`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const recordedGraphName = kind === 'root' ? `Folder/${'Readable graph name '.repeat(8).trim()}` : 'Child main';
    const fixture = await createChildPlaybackFixture(
      kind === 'nested child' ? 2 : 0,
      kind === 'prompt child' ? 'prompt' : 'complete',
      { graphName: recordedGraphName },
    );
    expect(fixture.recording.events.some((event) => event.type === 'start')).toBe(false);
    let recorder = kind === 'root' ? fixture.rootRecording : fixture.recording;
    if (kind === 'legacy child') {
      const serialized = JSON.parse(recorder.serialize());
      for (const event of serialized.recording.events) if (event.data) delete event.data.execution;
      recorder = ExecutionRecorder.deserializeFromString(JSON.stringify(serialized));
    }
    if (kind === 'root') {
      // Replay priced and unpriced call evidence without making provider requests.
      const serialized = JSON.parse(recorder.serialize());
      const events = serialized.recording.events;
      const index = events.findIndex((event: { type: string }) => event.type === 'nodeStart');
      expect(index).toBeGreaterThanOrEqual(0);
      const start = events[index];
      const { nodeId, processId, execution } = start.data;
      const call = {
        nodeId,
        processId,
        execution,
        provider: 'openai',
        model: 'fixture-model',
        outcome: 'success',
        attemptIndex: 0,
      };
      events.splice(
        index + 1,
        0,
        {
          ts: start.ts,
          type: 'llmCallFinished',
          data: { ...call, callId: 'priced-llm', pricing: { status: 'known', costUsd: 0.01 } },
        },
        {
          ts: start.ts,
          type: 'llmCallFinished',
          data: { ...call, callId: 'unpriced-llm', pricing: { status: 'unknown', costUsd: 100 } },
        },
        {
          ts: start.ts,
          type: 'llmProfileAttempt',
          data: {
            ...call,
            eventId: 'priced-decision',
            family: 'classifier',
            stage: 'request',
            roundIndex: 0,
            classifierUsage: { inputTokens: 100, outputTokens: 10, estimatedCostUsd: 0.005 },
          },
        },
      );
      recorder = ExecutionRecorder.deserializeFromString(JSON.stringify(serialized));
    }
    // Production replay artifacts have a new ID, not the original bundle caller ID.
    const project =
      kind === 'root'
        ? { ...fixture.parent, metadata: { ...fixture.parent.metadata, id: 'detached-replay' as ProjectId } }
        : fixture.child;
    if (kind === 'root') {
      const registry = createBuiltInRegistry();
      // Topology-only nodes do not need execution events in the recorded history.
      project.graphs['main' as GraphId]!.nodes.push(
        registry.createDynamic('dataBus'),
        registry.createDynamic('dataBus'),
      );
    }
    const liveTargetReads: string[] = [];
    const neighbor = {
      ...fixture.child,
      metadata: { ...fixture.child.metadata, id: 'neighbor' as ProjectId, title: 'Neighbor' },
      graphs: {
        ...fixture.child.graphs,
        ['main' as GraphId]: {
          ...fixture.child.graphs['main' as GraphId]!,
          nodes: fixture.child.graphs['main' as GraphId]!.nodes.map((node) =>
            node.type === 'text' ? { ...node, data: { text: 'neighbor live evidence' } } : node,
          ),
        },
      },
    };
    const serializedRecording = recorder.serialize();
    const legacyRecording = JSON.parse(serializedRecording);
    for (const event of legacyRecording.recording.events) {
      if (event.type === 'graphStart') delete event.data.subgraphTargets;
    }
    let useLegacyRecording = false;
    let traceGate: Promise<void> | undefined;
    await page.addInitScript(() => {
      localStorage.setItem(
        'recoil-persist',
        JSON.stringify({
          defaultExecutor: 'browser',
          recordExecutions: false,
          settings: { recordingPlaybackLatency: 0 },
        }),
      );
      const saved: string[] = [];
      Object.defineProperty(window, 'showSaveFilePicker', {
        configurable: true,
        value: async () => ({
          createWritable: async () => ({
            write: async (content: string) => {
              saved.push(content);
            },
            close: async () => {},
          }),
        }),
      });
      (window as Window & { playbackExports?: string[] }).playbackExports = saved;
    });
    await page.route(
      (url) => url.pathname.startsWith('/api/'),
      (route) => route.fulfill({ status: 503, json: { error: 'No ambient API in playback fixture' } }),
    );
    await mockHostedEditorBootstrap(page);
    await page.route('**/api/workflows/subgraph-projects/**', (route) => {
      liveTargetReads.push(route.request().url());
      return route.fulfill({
        status: 403,
        json: {
          error:
            'This project belongs to a bundle. Only projects in the same bundle can reference it through a Subgraph node.',
        },
      });
    });
    await page.route('**/api/workflows/tree', (route) =>
      route.fulfill({
        json: {
          root: '/workflows',
          projects:
            kind === 'child' || kind === 'root'
              ? [
                  {
                    id: 'neighbor',
                    projectMetadataId: kind === 'root' ? 'playback-child' : 'neighbor',
                    name: kind === 'root' ? 'Current child' : 'Neighbor',
                    fileName: kind === 'root' ? 'Current child.rivet-project' : 'Neighbor.rivet-project',
                    absolutePath:
                      kind === 'root' ? '/workflows/Current child.rivet-project' : '/workflows/Neighbor.rivet-project',
                    relativePath: kind === 'root' ? 'Current child.rivet-project' : 'Neighbor.rivet-project',
                    updatedAt: '2026-10-19T00:00:00Z',
                    settings: { status: 'unpublished', endpointName: '', lastPublishedAt: null, publishedWebApps: [] },
                  },
                ]
              : [],
          folders: [],
          sync: { epoch: 'playback', revision: 0 },
        },
      }),
    );
    const currentChild = structuredClone(fixture.child);
    currentChild.metadata.title = 'Current child';
    currentChild.graphs['main' as GraphId]!.metadata!.name = 'Renamed live graph';
    await page.route('**/api/projects/load', (route) =>
      route.fulfill({
        json: {
          contents: serializeReplayProject(kind === 'root' ? currentChild : neighbor),
          datasetsContents: null,
          revisionId: null,
        },
      }),
    );
    await page.route(/\/api\/workflows\/recordings\/workflows(?:\?.*)?$/, (route) =>
      route.fulfill({ json: { workflows: [], totals: { totalRuns: 2, failedRuns: 0, suspiciousRuns: 0 } } }),
    );
    const root: WorkflowRecordingRunSummary = {
      id: 'parent-run',
      workflowId: 'parent',
      createdAt: '2026-10-19T10:00:00Z',
      runKind: 'latest',
      status: 'succeeded',
      durationMs: 1,
      endpointNameAtExecution: 'Parent run',
      hasReplayDataset: false,
      recordingCompressedBytes: 10,
      recordingUncompressedBytes: 20,
      projectCompressedBytes: 10,
      projectUncompressedBytes: 20,
      datasetCompressedBytes: 0,
      datasetUncompressedBytes: 0,
      executionIdentity: { surface: 'workflow_endpoint', correlationId: 'playback-family' },
    };
    const child: WorkflowRecordingRunSummary = {
      ...root,
      id: 'child-run',
      workflowId: 'child',
      endpointNameAtExecution: 'Subgraph: Child main',
      executionIdentity: { surface: 'subgraph_project', correlationId: 'playback-family', graphName: 'Child main' },
      sourceProjectName: 'Child replay',
      sourceProjectRelativePath: 'Bundle/Child.rivet-project',
      status: kind === 'nested child' ? 'failed' : kind === 'legacy child' ? 'suspicious' : 'succeeded',
      durationMs: 1234,
      runKind: kind === 'prompt child' ? 'editor' : kind === 'legacy child' ? 'published' : 'latest',
      errorMessage:
        kind === 'nested child' ? `Historical run failure: ${'long-unbroken-detail'.repeat(30)}` : undefined,
    };
    await page.route('**/api/workflows/recordings/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/summary'))
        return kind === 'root'
          ? route.fulfill({ status: 404, json: { error: 'Older server without recording summaries' } })
          : route.fulfill({
              json:
                kind === 'child'
                  ? { ...child, executionIdentity: undefined, endpointNameAtExecution: 'Recorded endpoint' }
                  : child,
            });
      if (url.pathname.endsWith('/runs'))
        return route.fulfill({
          json: {
            workflowId: '',
            page: 1,
            pageSize: 20,
            totalRuns: 1,
            totalRunsExact: true,
            statusFilter: 'all',
            runs: [root],
          },
        });
      if (url.pathname.endsWith('/sub-runs'))
        return route.fulfill({
          json: {
            workflowId: root.id,
            page: Number(url.searchParams.get('page') ?? 1),
            pageSize: Number(url.searchParams.get('pageSize') ?? 100),
            totalRuns: 1,
            totalRunsExact: true,
            statusFilter: 'all',
            runs: [child],
          },
        });
      if (url.pathname.endsWith('/recording')) {
        await traceGate;
        return route.fulfill({
          contentType: 'text/plain',
          body:
            kind === 'child' && url.pathname.includes('/parent-run/')
              ? fixture.rootRecording.serialize()
              : useLegacyRecording
                ? JSON.stringify(legacyRecording)
                : serializedRecording,
        });
      }
      if (url.pathname.endsWith('/replay-project'))
        return route.fulfill({
          contentType: 'text/plain',
          body: serializeReplayProject(
            kind === 'child' && url.pathname.includes('/parent-run/') ? fixture.parent : project,
          ),
        });
      if (url.pathname.endsWith('/replay-dataset'))
        return route.fulfill({ status: 404, json: { error: 'No replay dataset' } });
      return route.fallback();
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await authenticateIfNeeded(page);
    await waitForDashboardReady(page);
    const editor = page.frameLocator('iframe.dashboard-editor-frame');
    if (kind === 'child') {
      await page.locator('.project-row', { hasText: 'Neighbor' }).dblclick();
      await expect(editor.locator('.node[data-nodeid="child-text"]')).toBeVisible();
      await editor.locator('.run-button button').first().click();
      await expect(editor.locator('.node[data-nodeid="child-text"] .node-output')).toContainText(
        'neighbor live evidence',
      );
    }
    if (kind === 'root') {
      await page.locator('.project-row', { hasText: 'Current child' }).dblclick();
      await expect(editor.locator('.node[data-nodeid="child-text"]')).toBeVisible();
    }
    await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
    const modal = page.getByTestId('run-recordings-modal');
    await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
    const childRow = modal.locator('.run-recordings-run').filter({ hasText: 'Called graph: Child main' });
    await expect(childRow).toBeVisible();
    if (kind === 'legacy child') {
      await expect(childRow.locator('.run-recordings-badge.suspicious')).toHaveText('No final result');
      await expect(childRow).toContainText('The run ended without a confirmed final result.');
    }
    await childRow.locator('.run-recordings-run-open-button').click();
    await expect(modal).toBeHidden();
    const recordingInfo = editor.getByRole('region', { name: 'Loaded recording', exact: true });
    await expect(recordingInfo).toBeVisible();
    await expect(recordingInfo.getByRole('button', { name: 'Unload Recording', exact: true })).toHaveCount(0);
    if (kind === 'child') {
      await editor.locator('body').press('Control+s');
      const warning = editor
        .locator('.Toastify__toast--warning')
        .filter({ hasText: 'Recording replay projects are read-only' });
      await expect(warning).toBeVisible();
      await expect(warning).not.toContainText('Use Save As');
      await expect(editor.locator('.Toastify__toast--error')).toHaveCount(0);
      // This auto-dismissed warning is incidental to the replay contract.
      await expect(warning).toBeHidden();
    }
    if (kind === 'root') {
      const label = editor.locator('.node [data-recorded-target]');
      await expect(label).toHaveText(`Child replay / ${recordedGraphName}`);
      await expect(label).toHaveAttribute('title', new RegExp('Readable graph name'));
      await expect(label).not.toContainText('Current child');
      expect(
        await label.evaluate(
          (element) => element.getBoundingClientRect().width <= element.closest('.node')!.getBoundingClientRect().width,
        ),
      ).toBe(true);
      await expect(editor.locator('.node .target-error')).toHaveCount(0);
      await expect(editor.getByRole('combobox', { name: 'Subgraph graph', exact: true })).toHaveCount(0);
    }
    const panelLayout = await recordingInfo.evaluate((panel) => {
      const bounds = panel.getBoundingClientRect();
      const controls = panel.querySelector('.action-bar-controls')!;
      const play = controls.querySelector('.run-button')!.getBoundingClientRect();
      const more = controls.querySelector('.more-menu')!.getBoundingClientRect();
      return {
        leftInset: play.left - bounds.left,
        metadataInset: panel.querySelector('.loaded-recording-label')!.getBoundingClientRect().left - bounds.left,
        rightInset: bounds.right - more.right,
        contentGap:
          panel.querySelector('.loaded-recording-info')!.getBoundingClientRect().top -
          controls.getBoundingClientRect().bottom,
        sameRow: play.top === more.top,
        infoFont: getComputedStyle(panel.querySelector('.loaded-recording-info')!).fontSize,
        contentRightPadding: parseFloat(getComputedStyle(panel.querySelector('.loaded-recording-info')!).paddingRight),
        playWidth: play.width,
        panelFont: getComputedStyle(panel).fontSize,
        overflows: panel.scrollWidth > panel.clientWidth,
      };
    });
    expect(panelLayout.leftInset).toBeCloseTo(9, 0);
    expect(panelLayout.metadataInset).toBeCloseTo(9, 0);
    expect(panelLayout.rightInset).toBeCloseTo(9, 0);
    expect(panelLayout.contentGap).toBeCloseTo(12, 0);
    expect(panelLayout.sameRow).toBe(true);
    expect(panelLayout.infoFont).toBe(panelLayout.panelFont);
    expect(panelLayout.contentRightPadding).toBeGreaterThanOrEqual(panelLayout.playWidth * 0.4);
    expect(panelLayout.contentRightPadding).toBeLessThanOrEqual(panelLayout.playWidth * 0.6);
    expect(panelLayout.overflows).toBe(false);
    if (kind === 'child' || kind === 'nested child') {
      await page.mouse.move(0, 0);
      await page.setViewportSize({ width: 900, height: 700 });
      await expect(recordingInfo).toBeVisible();
      const originalStyle = await recordingInfo.getAttribute('style');
      try {
        for (const fontSize of [14, 15, 20]) {
          const layout = await recordingInfo.evaluate((panel, variables) => {
            for (const [name, value] of Object.entries(variables)) panel.style.setProperty(name, String(value));
            const bounds = panel.getBoundingClientRect();
            const info = panel.querySelector<HTMLElement>('.loaded-recording-info')!;
            return {
              fits: bounds.left >= 0 && bounds.right <= window.innerWidth && panel.scrollWidth <= panel.clientWidth,
              contentFits: info.scrollWidth <= info.clientWidth,
              padding: parseFloat(getComputedStyle(info).paddingRight),
            };
          }, getUiFontSizeCssVariables(fontSize));
          expect(layout.fits, `recording panel at ${fontSize}px UI size`).toBe(true);
          expect(layout.contentFits, `recording details at ${fontSize}px UI size`).toBe(true);
          expect(layout.padding).toBeCloseTo(64 * getUiFontScale(fontSize), 2);
        }
      } finally {
        await recordingInfo.evaluate((panel, originalStyle) => {
          if (originalStyle == null) panel.removeAttribute('style');
          else panel.setAttribute('style', originalStyle);
        }, originalStyle);
        await page.setViewportSize({ width: 1600, height: 1000 });
      }
    }
    await expect(recordingInfo).not.toContainText('Details inferred from recording events');
    await expect(recordingInfo).not.toContainText('Project:');
    await expect(recordingInfo).not.toContainText('Graph:');
    await expect(recordingInfo).not.toContainText('Child main');
    await expect(recordingInfo).not.toContainText('playback-family');
    await expect(recordingInfo).toContainText(`Endpoint at execution: ${kind === 'child' ? 'Recorded endpoint' : '—'}`);
    const rows = recordingInfo.locator('.loaded-recording-heading');
    await expect(rows).toHaveCount(1);
    await expect(recordingInfo.locator('.loaded-recording-tag')).toHaveCount(1);
    await expect(rows.locator('.loaded-recording-tag')).toHaveText(
      child.status === 'failed' ? 'Failed' : child.status === 'suspicious' ? 'No final result' : 'Succeeded',
    );
    expect(await rows.evaluate((row) => row.firstElementChild?.classList.contains('loaded-recording-tag'))).toBe(true);
    await expect(rows.locator(':scope > span')).toContainText(/\d{4}/);
    await expect(recordingInfo).not.toContainText('1.23 s');
    if (kind === 'root') await expect(recordingInfo).not.toContainText('Parent');
    await expect(editor.locator('.recording-border')).toHaveAttribute('data-recording-status', child.status);
    if (kind === 'root') await expect(editor.locator('.radio-data-bus-rail .data-bus-group')).toHaveCount(2);
    const frameBounds = await editor.locator('.recording-border').evaluate((frame) => {
      const bounds = frame.getBoundingClientRect();
      const tabs = document.querySelector('.projects-container')!.getBoundingClientRect();
      const bus = document.querySelector('.radio-data-bus-rail')?.getBoundingClientRect();
      return {
        top: bounds.top,
        left: bounds.left,
        right: bounds.right,
        viewportWidth: window.innerWidth,
        tabsBottom: tabs.bottom,
        busTop: bus?.top,
        busBottom: bus?.bottom,
        pointerEvents: getComputedStyle(frame).pointerEvents,
      };
    });
    expect(frameBounds.top).toBeCloseTo(frameBounds.tabsBottom, 0);
    expect(frameBounds.left).toBe(0);
    expect(frameBounds.right).toBe(frameBounds.viewportWidth);
    expect(frameBounds.pointerEvents).toBe('none');
    if (kind === 'root') {
      expect(frameBounds.top).toBeCloseTo(frameBounds.busTop!, 0);
      expect(frameBounds.top).toBeLessThan(frameBounds.busBottom!);
      await page.screenshot({ path: '../../artifacts/playwright/recording-databus-frame.png' });
    }
    const color = child.status === 'failed' ? 'error' : child.status === 'suspicious' ? 'warning' : 'success';
    const recordingTabIcon = editor.locator('.projects-container .project.active .recording-tab-icon');
    await expect(recordingTabIcon).toHaveAttribute('data-recording-status', child.status);
    await expect(editor.locator('.projects-container .project.active')).not.toHaveClass(/has-unsaved-changes/);
    await expect(recordingTabIcon).toHaveAttribute('style', `color: var(--${color});`);
    expect(
      await recordingTabIcon.evaluate((icon) => {
        const title = icon.nextElementSibling!.getBoundingClientRect();
        const bounds = icon.getBoundingClientRect();
        return bounds.width > 0 && bounds.width < 20 && bounds.right <= title.left;
      }),
    ).toBe(true);
    await expect(editor.locator('.recording-border')).toHaveAttribute('style', `--recording-color: var(--${color});`);
    if (child.errorMessage) await expect(recordingInfo).toContainText(child.errorMessage);
    if (['child', 'nested child', 'legacy child'].includes(kind))
      await recordingInfo.screenshot({ path: `../../artifacts/playwright/loaded-recording-${child.status}.png` });
    const play = editor.getByRole('button', { name: 'Play Recording', exact: true });
    const output = editor.locator('.node[data-nodeid="child-text"] .node-output');
    let previousActivityKey: string | undefined;
    for (let iteration = 0; iteration < 3; iteration++) {
      await expect(play).toBeEnabled();
      await play.click();
      // A re-enabled button and unchanged output can both belong to the
      // previous replay. Require fresh, completed activity for every click.
      await editor.getByRole('button', { name: 'Open Run Activity', exact: true }).click();
      const activity = editor.locator('[aria-label="Run Activity"]');
      const firstActivity = activity.locator('[data-activity-key]').first();
      await expect(firstActivity).toHaveAttribute('data-activity-key', /.+/);
      if (previousActivityKey !== undefined)
        await expect(firstActivity).not.toHaveAttribute('data-activity-key', previousActivityKey);
      await expect(activity.locator('.run-activity-status')).toHaveClass(/status-completed/);
      previousActivityKey = (await firstActivity.getAttribute('data-activity-key'))!;
      await activity.getByRole('button', { name: 'Close Run Activity', exact: true }).click();
      await expect(editor.getByRole('button', { name: 'Abort', exact: true })).toHaveCount(0);
      await expect(play).toBeEnabled();
      if (kind === 'nested child' && iteration > 0) {
        await expect(editor.getByText('Execution: 2/2', { exact: true })).toBeVisible();
        await editor.locator('.graph-item[data-graphid="main"] .graph-item-select').click();
      }
      if (kind !== 'root') await expect(output).toContainText('child playback evidence');
      await expect(editor.getByRole('dialog', { name: 'User Input', exact: true })).toHaveCount(0);
      // One recorded invocation must not acquire a selector merely because it was played again.
      await expect(editor.getByText(/^Execution: \d+\/\d+$/)).toHaveCount(0);
      if (kind === 'nested child') {
        await editor
          .locator('.node[data-nodeid="nested-call"]')
          .getByRole('button', { name: 'Go to subgraph', exact: true })
          .click();
        await expect(editor.getByText('Execution: 2/2', { exact: true })).toBeVisible();
        await editor.getByRole('button', { name: 'Previous execution (all nodes)', exact: true }).click();
        await expect(editor.getByText('Execution: 1/2', { exact: true })).toBeVisible();
        await expect(editor.locator('.node[data-nodeid="leaf-text"] .node-output')).toContainText(
          'child playback evidence',
        );
      }
    }
    await editor.getByRole('button', { name: 'Open Run Activity', exact: true }).click();
    await expect(editor.locator('.projects-container .project.active')).not.toHaveClass(/has-unsaved-changes/);
    await expect(recordingTabIcon).toHaveAttribute('data-recording-status', child.status);
    await expect(editor.locator('[aria-label="Run Activity"]')).toContainText(
      kind === 'root' ? 'Parent' : 'Child main',
    );
    if (kind === 'root') {
      const drawer = editor.locator('[aria-label="Run Activity"]');
      const summary = drawer.locator('.run-activity-heading .run-activity-summary');
      await expect(summary).toContainText('$0.015000 partial (LLM: $0.010000 partial + Decision AI: $0.005000)');
      for (const width of [1600, 1000, 560]) {
        await page.setViewportSize({ width, height: 1000 });
        await expect(summary).toBeVisible();
        const layout = await drawer.evaluate((element) => {
          const header = element.querySelector('.run-activity-header')!;
          const close = element.querySelector('[aria-label="Close Run Activity"]')!;
          return {
            fits: header.scrollWidth <= header.clientWidth + 1,
            closeRight: close.getBoundingClientRect().right,
            drawerRight: element.getBoundingClientRect().right,
            summaryWidth: element.querySelector('.run-activity-heading .run-activity-summary')!.getBoundingClientRect()
              .width,
            drawerWidth: element.getBoundingClientRect().width,
          };
        });
        expect(layout.fits).toBe(true);
        expect(layout.closeRight).toBeLessThanOrEqual(layout.drawerRight);
        if (width === 560) expect(layout.summaryWidth).toBeGreaterThan(layout.drawerWidth * 0.75);
        await drawer.screenshot({ path: test.info().outputPath(`run-activity-cost-breakdown-${width}.png`) });
      }
      await page.setViewportSize({ width: 1600, height: 1000 });
    }
    // A graph name in the drawer header alone doesn't prove playback populated it.
    const activityRows = editor.locator('[aria-label="Run Activity"] .run-activity-row');
    await expect(activityRows.first()).toBeVisible();
    const activityToggle = activityRows.first().locator('button.collapsible-panel-toggle');
    await activityToggle.click();
    const detailId = await activityToggle.getAttribute('aria-controls');
    expect(detailId).toBeTruthy();
    await expect(editor.locator(`[id="${detailId}"]`)).toHaveCount(1);
    await expect(
      activityRows.filter({ hasText: kind === 'root' ? 'Subgraph' : 'Recorded child output' }).first(),
    ).toBeVisible();
    await editor
      .locator('[aria-label="Run Activity"]')
      .getByRole('button', { name: 'Close Run Activity', exact: true })
      .click();
    await editor.locator('button.more-menu').click();
    await editor.getByRole('button', { name: 'Export recording', exact: true }).click();
    const saved = () =>
      page
        .locator('iframe.dashboard-editor-frame')
        .evaluate(
          (frame) =>
            ((frame as HTMLIFrameElement).contentWindow as Window & { playbackExports?: string[] }).playbackExports,
        );
    await expect.poll(saved).toEqual([serializedRecording]);
    if (kind === 'child') {
      const moveReplayNode = async () => {
        const node = editor.locator('.node[data-nodeid="child-text"]');
        const before = await node.evaluate((element) => (element as HTMLElement).style.transform);
        const title = (await node.locator('.node-title').boundingBox())!;
        await page.mouse.move(title.x + title.width / 2, title.y + title.height / 2);
        await page.mouse.down();
        await page.mouse.move(title.x + title.width / 2 + 60, title.y + title.height / 2 + 30, { steps: 6 });
        await page.mouse.up();
        await expect.poll(() => node.evaluate((element) => (element as HTMLElement).style.transform)).not.toBe(before);
        // dnd-kit's pointer sensor deliberately captures clicks for 50 ms after
        // drag end. Settle that exact quarantine before issuing a single Play /
        // Close command in one task; otherwise the test never reaches the owner
        // race it claims to verify. Do not conceal it by retrying either command.
        await node.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 75)));
      };
      await editor.locator('.projects-container .project').filter({ hasText: 'Neighbor' }).click();
      await expect(play).toHaveCount(0);
      await expect(editor.getByRole('region', { name: 'Loaded recording', exact: true })).toHaveCount(0);
      await expect(editor.locator('.projects-container .project.active .recording-tab-icon')).toHaveCount(0);
      await expect(
        editor
          .locator('.projects-container .project')
          .filter({ hasText: 'Child replay' })
          .locator('.recording-tab-icon'),
      ).toHaveAttribute('data-recording-status', 'succeeded');
      await expect(editor.locator('.node[data-nodeid="child-text"] .node-output')).toContainText(
        'neighbor live evidence',
      );
      await expect(editor.getByText(/^Execution: \d+\/\d+$/)).toHaveCount(0);
      await editor.locator('.projects-container .project').filter({ hasText: 'Child replay' }).click();
      await expect(play).toBeEnabled();
      await expect(output).toContainText('child playback evidence');
      // One macrotask deliberately switches/ closes the owner before the
      // executor's preparation repaint yield can finish.
      await play.evaluate((button) => {
        (button as HTMLButtonElement).click();
        const neighborTab = [...document.querySelectorAll<HTMLElement>('.projects-container .project')].find((tab) =>
          tab.textContent?.includes('Neighbor'),
        );
        if (!neighborTab) throw new Error('Missing neighbor tab');
        neighborTab.click();
      });
      await expect(play).toHaveCount(0);
      await expect(editor.locator('.node[data-nodeid="child-text"] .node-output')).toContainText(
        'neighbor live evidence',
      );
      await editor.locator('.projects-container .project').filter({ hasText: 'Child replay' }).click();
      await expect(play).toBeEnabled();
      await expect(output).toContainText('child playback evidence');
      await expect(editor.getByText(/^Execution: \d+\/\d+$/)).toHaveCount(0);
      // Cancel as soon as the reserved run's Abort control is rendered, then
      // switch tabs in that same turn, before preparation can settle.
      await play.evaluate(
        (button) =>
          new Promise<void>((resolve, reject) => {
            const timeout = window.setTimeout(() => {
              observer.disconnect();
              reject(new Error('Playback did not expose Abort'));
            }, 5000);
            const observer = new MutationObserver(() => {
              if (!button.textContent?.includes('Abort')) return;
              observer.disconnect();
              window.clearTimeout(timeout);
              const neighborTab = [...document.querySelectorAll<HTMLElement>('.projects-container .project')].find(
                (tab) => tab.textContent?.includes('Neighbor'),
              );
              if (!neighborTab) {
                reject(new Error('Missing neighbor tab'));
                return;
              }
              (button as HTMLButtonElement).click();
              neighborTab.click();
              resolve();
            });
            observer.observe(button, { childList: true, subtree: true, characterData: true });
            (button as HTMLButtonElement).click();
          }),
      );
      await expect(play).toHaveCount(0);
      await expect(editor.locator('.node[data-nodeid="child-text"] .node-output')).toContainText(
        'neighbor live evidence',
      );
      await editor.locator('.projects-container .project').filter({ hasText: 'Child replay' }).click();
      await expect(play).toBeEnabled();
      await expect(output).toContainText('child playback evidence');
      // Disposable replay geometry must not trigger an unsaved-close dialog.
      await moveReplayNode();
      await play.evaluate((button) => {
        (button as HTMLButtonElement).click();
        const close = document.querySelector<HTMLButtonElement>('.projects-container .project.active .close-project');
        if (!close) throw new Error('Missing replay close button');
        close.click();
      });
      await expect(editor.locator('.projects-container .project').filter({ hasText: 'Child replay' })).toHaveCount(0);
      await expect(editor.getByRole('dialog', { name: 'Unsaved changes', exact: true })).toHaveCount(0);
      await expect(play).toHaveCount(0);
      await expect(editor.locator('.node[data-nodeid="child-text"] .node-output')).toContainText(
        'neighbor live evidence',
      );
      await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
      await expect(modal).toBeVisible();
      await expect(modal.locator('.run-recordings-run').first()).toBeVisible();
      const expand = modal.getByRole('button', { name: 'Show sub-runs', exact: true });
      if (await expand.count()) await expand.click();
      await expect(childRow).toBeVisible();
      await childRow.locator('.run-recordings-run-open-button').click();
      await expect(modal).toBeHidden();
      await expect(play).toBeEnabled();
      await expect.poll(async () => (await output.allTextContents()).join('')).not.toContain('child playback evidence');
      await play.click();
      await expect(play).toBeEnabled();
      await expect(output).toContainText('child playback evidence');
      await expect(editor.getByText(/^Execution: \d+\/\d+$/)).toHaveCount(0);
      await moveReplayNode();
      // Keep a second recording open. Its activation changes the global loaded
      // recording, but must not strand the first tab's preparation reservation.
      await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
      await expect(modal).toBeVisible();
      await modal
        .locator('.run-recordings-run')
        .filter({ hasText: 'Parent run' })
        .locator('.run-recordings-run-open-button')
        .click();
      await expect(modal).toBeHidden();
      const parentTab = editor.locator('.projects-container .project').filter({ hasText: 'Parent' });
      await expect(parentTab).toBeVisible();
      await expect(parentTab.locator('.recording-tab-icon')).toHaveAttribute('data-recording-status', 'succeeded');
      await expect(
        editor
          .locator('.projects-container .project')
          .filter({ hasText: 'Child replay' })
          .locator('.recording-tab-icon'),
      ).toHaveAttribute('data-recording-status', 'succeeded');
      await expect(play).toBeEnabled();
      await editor.locator('.projects-container .project').filter({ hasText: 'Child replay' }).click();
      await expect(play).toBeEnabled();
      await play.evaluate((button) => {
        (button as HTMLButtonElement).click();
        const parent = [...document.querySelectorAll<HTMLElement>('.projects-container .project')].find((tab) =>
          tab.textContent?.includes('Parent'),
        );
        if (!parent) throw new Error('Missing second recording tab');
        parent.click();
      });
      await expect(parentTab).toHaveClass(/active/);
      await expect(play).toBeEnabled();
      await editor.locator('.projects-container .project').filter({ hasText: 'Child replay' }).click();
      await expect(play).toBeEnabled();
      await play.click();
      await expect(play).toBeEnabled();
      await expect(output).toContainText('child playback evidence');
      await expect(editor.getByText(/^Execution: \d+\/\d+$/)).toHaveCount(0);
      await parentTab.click();
      const inactiveReplay = editor.locator('.projects-container .project').filter({ hasText: 'Child replay' });
      await inactiveReplay.hover();
      await inactiveReplay.locator('.close-project').click();
      await expect(inactiveReplay).toHaveCount(0);
      await expect(parentTab).toHaveClass(/active/);
      await expect(editor.getByRole('dialog', { name: 'Unsaved changes', exact: true })).toHaveCount(0);
    }
    if (kind === 'root') {
      const call = editor
        .locator('.node')
        .filter({ has: editor.locator('[data-recorded-target]') })
        .first();
      await call.hover();
      await call.locator('.edit-button').click();
      const settings = editor.locator('.panel-container');
      await expect(settings.locator('[data-recorded-target]')).toBeVisible();
      await expect(settings.locator('[data-recorded-target]')).toHaveText(`Child replay / ${recordedGraphName}`);
      await expect(settings).toContainText('Recorded graph');
      await expect(settings.getByRole('group', { name: 'Subgraph graph source', exact: true })).toHaveCount(0);
      await expect(
        settings.getByText('Could not check this project’s published version.', { exact: true }),
      ).toHaveCount(0);
      await expect(recordingInfo.getByRole('button', { name: 'Unload Recording', exact: true })).toHaveCount(0);
      await expect(recordingInfo).toBeVisible();
      await expect(editor.locator('.projects-container .project.active .recording-tab-icon')).toHaveCount(1);
      await expect(call.locator('[data-recorded-target]')).toBeVisible();
      await expect(call.locator('.target-error')).toHaveCount(0);
      await expect(editor.locator('.projects-container .project.active')).not.toHaveClass(/has-unsaved-changes/);

      let releaseTrace!: () => void;
      traceGate = new Promise<void>((resolve) => {
        releaseTrace = resolve;
      });
      try {
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitForDashboardReady(page);
        const label = editor.locator('.node [data-recorded-target]');
        await expect(label).toContainText('playback-child / main');
        await expect(label).not.toHaveAttribute('title', /not captured/);
        releaseTrace();
        await expect(label).toHaveText(`Child replay / ${recordedGraphName}`);
        await page.screenshot({ path: test.info().outputPath('recorded-subgraph-names.png') });
      } finally {
        releaseTrace();
        traceGate = undefined;
      }

      useLegacyRecording = true;
      const active = editor.locator('.projects-container .project.active');
      await active.hover();
      await active.locator('.close-project').click();
      await page.getByRole('button', { name: 'Run recordings', exact: true }).click();
      await expect(modal).toBeVisible();
      await modal.getByRole('button', { name: 'Show sub-runs', exact: true }).click();
      await modal
        .locator('.run-recordings-run')
        .filter({ hasText: 'Called graph: Child main' })
        .locator('.run-recordings-run-open-button')
        .click();
      const legacyLabel = editor.locator('.node [data-recorded-target]');
      await expect(legacyLabel).toHaveText('playback-child / main');
      await expect(legacyLabel).toHaveAttribute('title', /Original names were not captured or are unavailable/);
    }
    expect(liveTargetReads).toEqual([]);
    expect(errors).toEqual([]);
  });
}
