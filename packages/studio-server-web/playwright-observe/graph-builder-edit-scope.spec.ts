import { expect, test, type Page } from '@playwright/test';
import {
  deserializeProject,
  serializeProject,
  type GraphId,
  type NodeId,
  type ProjectId,
} from '@valerypopoff/rivet2-core';
import type { GraphBuilderPolicyTurn } from '../../app/src/features/graphBuilder/sessionController.js';
import {
  mockHostedEditorBootstrap,
  openHostedDashboardFixture,
  openNodeTestProject,
} from './helpers/hostedEditorObserve';
import { createProjectSettingsFixture } from './helpers/projectSettingsObserve';

test('Graph Builder remembers the last submitted model and effort across close and reload', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
    localStorage.setItem('ai', JSON.stringify({ selectAssistModel: 'openai:gpt-4o' }));
    localStorage.setItem('recoil-persist', JSON.stringify({ settings: { openAiApiKey: 'synthetic-key' } }));
  });
  await page.route('https://api.openai.com/**', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { data: [] } });
    await route.fulfill({ status: 400, json: { error: { message: 'Synthetic stop after request capture' } } });
  });
  const editor = await openNodeTestProject(page, 'builder-model');
  const open = editor.getByRole('button', { name: 'Open AI Graph Builder' });
  const model = editor.getByRole('combobox', { name: 'Model', exact: true });
  const reasoning = editor.getByRole('combobox', { name: 'Reasoning' });
  await open.click();
  await expect(editor.getByText('Cmd + Enter to send', { exact: true })).toBeVisible();
  await expect(editor.getByText('GPT-4o', { exact: true })).toBeVisible();
  await expect(reasoning).toBeDisabled();
  await model.fill('Terra');
  await editor.getByText('GPT-6.1 Terra', { exact: true }).click();
  await reasoning.press('ArrowDown');
  await expect(editor.getByText('X-High', { exact: true })).toBeInViewport({ ratio: 0.99 });
  await editor.getByText('High', { exact: true }).click();
  const prompt = editor.getByPlaceholder('Describe the graph to create or edit...');
  await prompt.fill('Build a greeting');
  const sent = page.waitForRequest('https://api.openai.com/v1/responses');
  await prompt.press('Meta+Enter');
  expect((await sent).postDataJSON()).toMatchObject({ model: 'gpt-6.1-terra', reasoning: { effort: 'high' } });
  await expect(editor.getByText('GPT-6.1 Terra · High', { exact: true })).toBeVisible();
  await expect(model).toHaveCount(0);
  await editor.getByRole('button', { name: 'Start over' }).click();
  await expect(editor.getByText('High', { exact: true })).toBeVisible();
  await model.fill('GPT-5 mini');
  await model.press('Enter');
  await expect(editor.getByText('Default', { exact: true })).toBeVisible();
  await editor.getByRole('button', { name: 'Close modal' }).click();
  await open.click();
  await expect(editor.getByText('GPT-6.1 Terra', { exact: true })).toBeVisible();
  await expect(editor.getByText('High', { exact: true })).toBeVisible();
  await page.reload();
  await open.click();
  await expect(editor.getByText('GPT-6.1 Terra', { exact: true })).toBeVisible();
  await expect(editor.getByText('High', { exact: true })).toBeVisible();
});

test('Graph Builder keeps local restructuring opt-in, reviews the impact and restores the preview after a denied refinement', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32' });
    Object.defineProperty(navigator, 'userAgent', { value: 'Windows' });
    Object.defineProperty(navigator, 'userAgentData', { value: undefined });
  });
  await mockBuilder(page, (turn) => {
    expect(turn.workspace.allowRestructuring).toBe(true);
    expect(turn.workspace.allowRepositioning).toBeUndefined();
    expect(turn.workspace.helperSlots).toBeUndefined();
    if (turn.phase === 'repairing') {
      const denied = turn.diagnostics.find((d) => d.ruleId === 'outside-edit-scope');
      expect(denied?.message).toContain('Current graph');
      return { type: 'cannot-complete', reasonCode: 'request-conflict', reason: denied!.message };
    }
    const insert = turn.draftRevision === 0;
    return {
      type: 'compose',
      complete: true,
      baseRevision: turn.draftRevision,
      graphs: [
        {
          target: 'active',
          nodes: insert
            ? [
                {
                  id: 'format',
                  type: 'text',
                  title: 'Build URL',
                  settings: { text: 'https://orders.invalid/{{value}}' },
                },
              ]
            : [],
          removeConnections: [[insert ? 'prompt' : 'format', 'output', 'request', 'url']],
          connections: insert
            ? [
                ['prompt', 'output', 'format', 'value'],
                ['format', 'output', 'request', 'url'],
              ]
            : [],
        },
      ],
    };
  });
  const editor = await openNodeTestProject(
    page,
    'builder-scope',
    [
      {
        id: 'prompt',
        type: 'text',
        title: 'Prompt',
        data: { text: 'Hello' },
        visualData: { x: 100, y: 120, width: 260 },
      },
      {
        id: 'request',
        type: 'httpCall',
        title: 'Submit',
        data: { useUrlInput: true, url: '', method: 'GET', headers: '', body: '' },
        visualData: { x: 780, y: 120, width: 260 },
      },
    ],
    {
      connections: [{ outputNodeId: 'prompt', outputId: 'output', inputNodeId: 'request', inputId: 'url' }],
      extraGraphs: [
        { id: 'helper', name: 'Helper' },
        { id: 'reference', name: 'Reference' },
      ],
    },
  );

  const open = editor.getByRole('button', { name: 'Open AI Graph Builder' });
  await open.click();
  const current = editor.getByRole('radio', { name: 'Current graph' });
  const additional = editor.getByRole('radio', { name: 'Additional graphs' });
  await expect(editor.getByText('Ctrl + Enter to send', { exact: true })).toBeVisible();
  await expect(current).toBeChecked();
  const create = editor.getByRole('checkbox', { name: 'Allow creating helper graphs' });
  await expect(create).not.toBeChecked();
  await create.check();
  const move = editor.getByRole('checkbox', { name: 'Allow moving existing nodes' });
  await expect(move).not.toBeChecked();
  await move.check();
  await editor.getByPlaceholder('Describe the graph to create or edit...').fill('Update the prompt');
  const generate = editor.getByRole('button', { name: 'Generate', exact: true });
  await expect(generate).toBeEnabled();
  await expect(editor.getByText(/entire current graph/)).toBeVisible();
  const context = editor.getByRole('combobox', { name: 'Graphs to read without editing' });
  await context.fill('Reference');
  await context.press('Enter');
  await expect(current).toBeChecked();
  await additional.check();
  await expect(generate).toBeDisabled();
  const picker = editor.getByRole('combobox', { name: 'Additional graphs to edit' });
  await picker.fill('Helper');
  await picker.press('Enter');
  await expect(generate).toBeEnabled();
  const submit = await generate.boundingBox();
  expect(submit).not.toBeNull();
  for (const field of [create, picker, context, move]) {
    const box = await field.boundingBox();
    expect(box).not.toBeNull();
    expect(submit!.y).toBeGreaterThan(box!.y + box!.height);
  }
  await editor.getByRole('button', { name: 'Close modal' }).click();

  const node = editor.locator('.node[data-nodeid="prompt"]');
  await page.keyboard.down('Shift');
  const title = node.locator('.node-title');
  await title.hover();
  await expect(title).not.toHaveClass(/grabbable/);
  await title.click();
  await page.keyboard.up('Shift');
  await expect(node).toHaveClass(/\bselected\b/);
  await open.click();
  await expect(editor.getByRole('radio', { name: 'Selected nodes (1)' })).toBeChecked();
  await expect(additional).not.toBeChecked();
  await expect(editor.getByText('Choose graphs to read…')).toBeVisible();
  await expect(create).toHaveCount(0);
  await expect(move).not.toBeChecked();
  const restructure = editor.getByRole('checkbox', { name: 'Allow restructuring within selection' });
  await expect(restructure).not.toBeChecked();
  await restructure.check();
  await current.check();
  await expect(restructure).toHaveCount(0);
  await expect(create).not.toBeChecked();
  await expect(current).toBeChecked();
  await editor.getByRole('radio', { name: 'Selected nodes (1)' }).check();
  await expect(restructure).not.toBeChecked();
  await restructure.check();
  await editor.getByPlaceholder('Describe the graph to create or edit...').fill('Build the URL from the prompt');
  await generate.click();
  const button = (name: string) => editor.getByRole('button', { name, exact: true });
  await expect(button('Apply')).toBeEnabled();
  await expect(editor.getByText('Review the impact in Checks.')).toBeVisible();
  await button('Checks').click();
  await expect(editor.getByText('Impact', { exact: true })).toBeVisible();
  await expect(editor.locator('.graph-builder-session-diagnostic-warning')).toContainText([
    'HTTP request — URL rewired',
  ]);
  await editor.getByPlaceholder('Request changes…').fill('Remove the request URL connection');
  await button('Request changes').click();
  await expect(editor.getByText('Previous preview restored')).toBeVisible();
  await expect(editor.getByText(/Start over with Current graph/)).toBeVisible();
  await expect(editor.getByText(/Private draft · Revision 1/)).toBeVisible();
  await button('Apply').click();
  await button('View graph').click();
  await expect(editor.locator('.node[data-nodeid="format"]')).toBeVisible();
  await expect(editor.locator('.node[data-nodeid="request"]')).toBeVisible();
});

async function mockBuilder(page: Page, respond: (turn: GraphBuilderPolicyTurn) => object) {
  await page.addInitScript(() => {
    localStorage.setItem(
      'ai',
      JSON.stringify({
        selectAssistModel: 'custom',
        aiAssistCustomProviderBaseURL: 'https://builder-fixture.invalid/v1',
        aiAssistCustomModel: 'synthetic-model',
      }),
    );
    localStorage.setItem('recoil-persist', JSON.stringify({ settings: { customAiApiKey: 'synthetic-key' } }));
  });
  await page.route('https://builder-fixture.invalid/**', async (route) => {
    const body = route.request().postDataJSON();
    const turn = JSON.parse(body.messages.at(-1).content);
    const decision = respond(turn);
    const answer = { role: 'assistant', content: JSON.stringify(decision) };
    await route.fulfill({
      json: {
        id: 'synthetic',
        created: 1,
        model: 'synthetic-model',
        object: 'chat.completion',
        choices: [{ index: 0, message: answer, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      },
    });
  });
}

test('opt-in Evaluations compare private cases, require review of an unverified repair and rerun on refinement', async ({
  page,
}) => {
  const leaks: string[] = [];
  const privateData = /local-only-|suite-secret|case-secret|assertion-secret/;
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'showSaveFilePicker');
  });
  page.on('console', (msg) => {
    if (privateData.test(msg.text())) leaks.push(msg.type());
  });
  page.on('request', (request) => {
    if (privateData.test(request.postData() ?? '') || request.url().includes('must-not-run.invalid'))
      leaks.push(request.url());
  });
  const repairs: string[] = [];
  await mockBuilder(page, (turn) => {
    if (turn.phase === 'repairing') repairs.push(turn.diagnostics[0]!.ruleId);
    const revision = turn.draftRevision;
    const graph =
      revision === 1 || revision === 3
        ? {
            updates: [{ id: 'format', settings: { text: '{{name}}!' } }],
            nodes: [
              {
                id: 'network-' + revision,
                type: 'httpCall',
                title: 'Fetch',
                settings: { url: 'https://must-not-run.invalid/test' },
              },
            ],
          }
        : {
            updates: [{ id: 'format', settings: { text: revision === 0 ? '{{name}}?' : '{{name}}!' } }],
            removeNodes: revision === 2 ? ['network-1'] : [],
            nodes: [],
          };
    return {
      type: 'compose',
      baseRevision: revision,
      complete: true,
      graphs: [{ target: 'active', ...graph, connections: [] }],
    };
  });
  const editor = await openNodeTestProject(
    page,
    'builder-cases',
    [
      {
        id: 'in',
        title: 'Name',
        type: 'graphInput',
        data: { id: 'name', dataType: 'string' },
        visualData: { x: 0, y: 0 },
      },
      { id: 'format', title: 'Format', type: 'text', data: { text: '{{name}}' }, visualData: { x: 400, y: 0 } },
      {
        id: 'out',
        title: 'Greeting',
        type: 'graphOutput',
        data: { id: 'greeting', dataType: 'string' },
        visualData: { x: 800, y: 0 },
      },
    ],
    {
      connections: [
        { outputNodeId: 'in', outputId: 'data', inputNodeId: 'format', inputId: 'name' },
        { outputNodeId: 'format', outputId: 'output', inputNodeId: 'out', inputId: 'value' },
      ],
      evaluationLibrary: {
        version: 1,
        migratedLegacyProjectIds: [],
        data: {
          version: 1,
          baselines: [],
          suites: [
            {
              id: 'suite',
              name: 'suite-secret',
              targetGraphId: 'builder-cases-graph' as GraphId,
              datasetId: 'dataset',
              inputBindings: [{ graphInputId: 'name', datasetFieldId: 'who' }],
              evaluators: [],
              assertions: [
                {
                  id: 'test',
                  name: 'assertion-secret',
                  operator: 'equals',
                  outputPath: '$.greeting',
                  expected: { kind: 'dataset-field', fieldId: 'wanted' },
                },
              ],
            },
          ],
        },
        datasets: [
          {
            id: 'dataset',
            name: 'Names',
            fields: [
              { id: 'who', name: 'Name', role: 'input', dataType: 'string' },
              { id: 'wanted', name: 'Expected', role: 'expected', dataType: 'string' },
            ],
            cases: [
              { id: 'full', name: 'case-secret', values: { who: 'local-only-name', wanted: 'local-only-name!' } },
              { id: 'partial', name: 'Inputs only', values: { who: 'local-only-ignored' } },
            ],
          },
        ],
      },
    },
  );
  const button = (name: string) => editor.getByRole('button', { name, exact: true });
  await button('Open AI Graph Builder').click();
  await button('Checks').click();
  const row = editor.getByRole('checkbox', { name: 'case-secret' });
  await row.check();
  await expect(editor.getByText(/Skipped 1 case/)).toBeVisible();
  await button('Graph').click();
  await editor.getByPlaceholder('Describe the graph to create or edit...').fill('Append an exclamation mark');
  await button('Generate').click();
  const acknowledgment = editor.getByRole('checkbox', { name: /I accept revision 2/ });
  await expect(acknowledgment).toBeVisible();
  await expect(button('Apply')).toBeDisabled();
  await button('Checks').click();
  await expect(editor.getByText(/Failed on revision 1/)).toBeVisible();
  await expect(editor.getByText('Partial · Checked outputs passed')).toBeVisible();
  await expect(editor.getByText(/Draft · Unsupported node or execution mode · httpCall/)).toBeVisible();
  await acknowledgment.check();
  await expect(button('Apply')).toBeEnabled();
  await editor.getByPlaceholder('Request changes…').fill('Remove the HTTP call and fix the greeting.');
  await button('Request changes').click();
  await expect(editor.getByText(/Revision 3 · Passed/)).toBeVisible();
  await expect(acknowledgment).toHaveCount(0);
  await button('Checks').click();
  const result = editor.locator('.case-result').filter({ hasText: 'case-secret' });
  await expect(result).toContainText(/Failed · Output mismatch.*Passed.*Changed outputs · greeting/);
  await editor.getByText(/^Session trace ·/).click();
  const download = page.waitForEvent('download');
  await button('Export trace').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('graph-builder-trace.json');
  const chunks: Buffer[] = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  const trace = Buffer.concat(chunks).toString();
  expect(trace).not.toMatch(privateData);
  expect(trace).not.toContain('must-not-run.invalid');
  expect(JSON.parse(trace).attempts.map((entry: { behavior: string }) => entry.behavior)).toEqual([
    'failed',
    'unsupported',
    'passed',
  ]);
  await editor.getByPlaceholder('Request changes…').fill('Add a status check.');
  await button('Request changes').click();
  const unverified = editor.getByRole('checkbox', { name: /I accept revision 4/ });
  await expect(unverified).toBeVisible();
  await expect(unverified).not.toBeChecked();
  await expect(button('Apply')).toBeDisabled();
  await button('Undo last AI edit').click();
  await expect(button('Apply')).toBeEnabled();
  await button('Apply').click();
  await expect(button('View graph')).toBeVisible();
  await expect(editor.getByText(/Applied to the editor.*Passed/)).toBeVisible();
  expect(repairs).toEqual(['example-output-mismatch']);
  expect(leaks).toEqual([]);
});

test('Changes colors the changed words and aligns both markers after switching to a wrapped node', async ({ page }) => {
  const updates = [
    { id: 'short', title: 'Short' },
    { id: 'prompt', title: 'Greeting' },
  ];
  await mockBuilder(page, (turn) => ({
    type: 'compose',
    baseRevision: turn.draftRevision,
    complete: true,
    graphs: [{ target: 'active', nodes: [], connections: [], updates }],
  }));
  const editor = await openNodeTestProject(page, 'builder-wrapped-diff', [
    {
      id: 'short',
      type: 'text',
      title: 'First',
      data: { text: 'abc' },
      visualData: { x: 100, y: 520, width: 260 },
    },
    {
      id: 'prompt',
      type: 'text',
      title: 'Prompt',
      data: { text: 'long-preview-value-'.repeat(6) },
      visualData: { x: 100, y: 120, width: 260 },
    },
  ]);
  const button = (name: string) => editor.getByRole('button', { name, exact: true });
  await button('Open AI Graph Builder').click();
  await editor
    .getByPlaceholder('Describe the graph to create or edit...')
    .fill('Rename First to Short and Prompt to Greeting');
  await button('Generate').click();
  await expect(button('Apply')).toBeEnabled();
  await button('Changes').click();
  const comparison = editor.locator('.project-compare-monaco-diff-editor');
  await expect(comparison).toContainText('Short');
  await expect(comparison.locator('.line-insert')).toBeVisible();
  await button('Next change').click();
  await expect(comparison.locator('.line-delete')).toBeVisible();
  await expect(comparison.locator('.line-insert')).toBeVisible();
  const titles = comparison.locator('.view-line').filter({ hasText: 'title:' });
  await expect(titles.locator('.diff-text-removed')).toHaveText('Prompt');
  await expect(titles.locator('.diff-text-added')).toHaveText('Greeting');

  // Let the browser resolve the theme's color-mix() without depending on a CSS serialization format.
  const colors = await titles.locator('.diff-text-removed, .diff-text-added').evaluateAll((spans) => {
    const ctx = document.createElement('canvas').getContext('2d')!;
    return spans.map((span) => {
      ctx.fillStyle = getComputedStyle(span).color;
      ctx.fillRect(0, 0, 1, 1);
      const [red, green] = ctx.getImageData(0, 0, 1, 1).data;
      return red! - green!;
    });
  });
  expect(colors[0]).toBeGreaterThan(0);
  expect(colors[1]).toBeLessThan(0);

  // The whole document fits. Each transparent ruler should have ink at the title's midpoint.
  await expect
    .poll(() =>
      comparison.evaluate((root) =>
        ['original', 'modified'].map((side) => {
          const lines = Array.from(root.querySelectorAll('.' + side + '-in-monaco-diff-editor .view-line'));
          const title = lines.find((line) => line.textContent?.includes('title:'))!.getBoundingClientRect();
          const ruler = root.querySelector<HTMLCanvasElement>('canvas.' + side + '.diffOverviewRuler')!;
          const rect = ruler.getBoundingClientRect();
          const y = Math.floor(((title.top + title.height / 2 - rect.top) * ruler.height) / rect.height);
          return !!ruler.getContext('2d')!.getImageData(0, y, 1, 1).data[3];
        }),
      ),
    )
    .toEqual([true, true]);
});

test('review and refine one private draft before applying it in a single undo step', async ({ page }) => {
  const canaries = /private-call|Private caller|canary-secret|affected-caller/;
  const leaks: string[] = [];
  page.on('console', (message) => {
    if (canaries.test(message.text())) leaks.push(message.type());
  });
  await mockBuilder(page, (turn) => {
    expect(JSON.stringify(turn)).not.toMatch(canaries);
    if (turn.phase === 'gathering-context') {
      if (!turn.contextResults.length)
        return {
          type: 'request-context',
          requests: [
            { type: 'list-project-resources', kinds: ['caller'], limit: 5 },
            { type: 'inspect-nodes', nodeIds: ['prompt'] },
          ],
        };
      expect(turn.contextResults).toMatchObject([
        { status: 'ok', payload: { resources: [] } },
        { status: 'ok', payload: { nodes: [{ id: 'prompt', settings: { text: 'start-marker' } }] } },
      ]);
      return { type: 'clarify', question: 'What should the prompt say?' };
    }
    expect(turn.phase, JSON.stringify(turn.diagnostics)).not.toBe('repairing');

    const message = turn.transcript.at(-1);
    if (message?.type === 'refinement' && message.request === 'Publish it') {
      return { type: 'cannot-complete', reasonCode: 'unsupported-capability', reason: 'Cannot publish this graph.' };
    }
    if (message?.type === 'refinement' && message.request === 'Add a helper') {
      return { type: 'clarify', question: 'Which helper?' };
    }

    const initial = message?.type === 'clarification-answer';
    if (!initial) expect(message).toMatchObject({ type: 'refinement', request: 'Change it to final-marker' });
    return {
      type: 'compose',
      baseRevision: turn.draftRevision,
      complete: true,
      graphs: [
        {
          target: 'active',
          removeNodes: initial ? ['obsolete'] : [],
          updates: [{ id: 'prompt', settings: { text: initial ? message.answer : 'final-marker' } }],
          nodes: initial
            ? [{ id: 'result', type: 'graphOutput', title: 'Result', settings: { id: 'result', dataType: 'string' } }]
            : [],
          connections: initial ? [['prompt', 'output', 'result', 'value']] : [],
        },
      ],
    };
  });
  const editor = await openNodeTestProject(
    page,
    'builder-review',
    [
      {
        id: 'prompt',
        type: 'text',
        title: 'Prompt',
        data: { text: 'start-marker', apiKey: 'canary-secret' },
        visualData: { x: 100, y: 120, width: 260 },
      },
      {
        id: 'obsolete',
        type: 'text',
        title: 'Obsolete',
        data: { text: 'Unused', apiKey: 'canary-secret-old' },
        visualData: { x: 100, y: 420, width: 260 },
      },
    ],
    {
      extraGraphs: [
        {
          id: 'consumer',
          name: 'Checkout',
          nodes: [
            {
              id: 'private-call',
              type: 'subGraph',
              title: 'Private caller',
              data: { graphId: 'builder-review-graph' },
              visualData: { x: 0, y: 0 },
            },
          ],
        },
      ],
    },
  );
  const node = editor.locator('.node[data-nodeid="prompt"]');
  await expect(node).toContainText('start-marker');
  const button = (name: string) => editor.getByRole('button', { name, exact: true });
  const output = editor.locator('.node[data-nodeid="result"]');
  await button('Open AI Graph Builder').click();
  await editor
    .getByPlaceholder('Describe the graph to create or edit...')
    .fill('Remove Obsolete, update the prompt and connect it to an output');
  await button('Generate').click();
  await expect(editor.getByRole('log', { name: 'Graph Builder messages' })).toContainText(
    'What should the prompt say?',
  );
  await editor.getByPlaceholder('Answer Rivet…').fill('updated-marker');
  await button('Send answer').click();
  await expect(button('Apply')).toBeEnabled();
  await expect(button('Request changes')).toBeInViewport({ ratio: 0.98 });
  await expect(button('Graph')).toBeInViewport({ ratio: 0.98 });
  await expect(button('Inspect Graph Output - Result')).toBeVisible();
  await expect(editor.getByText('This edit removes a node with protected settings.')).toBeVisible();
  const comparison = editor.locator('.project-compare-monaco-diff-editor');
  await editor.getByRole('button', { name: /Inspect Prompt .*output.*Result.*value/ }).press('Enter');
  await expect(comparison.locator('.diff-text-added').filter({ hasText: 'inputNodeId' })).toBeVisible();
  await button('Graph').click();
  await button('Inspect Prompt').click();
  await expect(comparison).toContainText('start-marker');
  await expect(comparison).toContainText('updated-marker');
  await button('Checks').click();
  await expect(editor.getByText(/Not run · No cases selected/)).toBeVisible();
  const callers = editor.locator('.graph-builder-session-diagnostics').filter({ hasText: 'Checkout' });
  await expect(callers).toContainText('Checkout');
  await expect(callers).not.toContainText('private-call');
  expect(leaks).toEqual([]);
  const followUp = editor.getByPlaceholder('Request changes…');
  await followUp.fill('Publish it');
  await button('Request changes').click();
  await expect(editor.getByText('Previous preview restored')).toBeVisible();
  await expect(editor.getByText(/Private draft · Revision 1/)).toBeVisible();
  await expect(button('Apply')).toBeEnabled();
  await followUp.fill('Add a helper');
  await button('Request changes').click();
  await editor.getByPlaceholder('Answer Rivet…').fill('An unfinished answer');
  await button('Cancel refinement').click();
  await expect(editor.getByText('Refinement canceled.')).toBeVisible();
  await expect(followUp).toHaveValue('');
  await expect(button('Apply')).toBeEnabled();
  await followUp.fill('Change it to final-marker');
  await expect(button('Apply')).toBeDisabled();
  await followUp.press('Control+Enter');
  await expect(editor.getByText(/Private draft · Revision 2/)).toBeVisible();
  await button('Changes').click();
  await expect(comparison).toContainText('start-marker');
  await expect(comparison).toContainText('final-marker');
  await expect(editor.getByLabel('Change to inspect')).toContainText('Removes protected settings · Obsolete');
  const compare = editor.getByRole('combobox', { name: 'Compare changes' });
  await compare.selectOption({ label: 'Last AI edit' });
  await expect(comparison).toContainText('updated-marker');
  await expect(comparison).toContainText('final-marker');
  await expect(editor.getByLabel('Change to inspect')).toContainText('data.text');
  await expect(editor.getByLabel('Change to inspect')).not.toContainText('Obsolete');
  await button('Undo last AI edit').click();
  await expect(editor.getByText(/Private draft · Revision 1/)).toBeVisible();
  await expect(compare).toHaveCount(0);
  await expect(button('Undo last AI edit')).toHaveCount(0);
  await expect(editor.getByRole('log')).not.toContainText('final-marker');
  await button('Changes').click();
  await expect(comparison).toContainText('updated-marker');
  await expect(comparison).not.toContainText('final-marker');
  await followUp.fill('Change it to final-marker');
  await button('Request changes').click();
  await expect(editor.getByText(/Private draft · Revision 2/)).toBeVisible();
  const obsolete = editor.locator('.node[data-nodeid="obsolete"]');
  await expect(obsolete).toBeVisible();
  await expect(node).toContainText('start-marker');
  await expect(output).toHaveCount(0);
  await button('Apply').click();
  await button('View graph').click();
  await expect(node).toContainText('final-marker');
  await expect(output).toBeVisible();
  await expect(obsolete).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(obsolete).toBeVisible();
  await expect(output).toHaveCount(0);
  await expect(node).toContainText('start-marker');
});

for (const scenario of ['fresh', 'existing', 'transient'] as const) {
  test('helpers survive Apply, history and reopening (' + scenario + ' project)', async ({ page }) => {
    const existing = scenario === 'existing';
    const transient = scenario === 'transient';
    let proposals = 0;
    let reviewedHelperId: string | undefined;
    let mainId = 'main' as GraphId;
    await mockBuilder(page, ({ draftRevision: baseRevision, workspace }) => {
      proposals++;
      if (transient)
        mainId = workspace.documents.find((d) => d.path === workspace.activeDocument.path)!.graphId as GraphId;
      if (baseRevision > 0) {
        reviewedHelperId = workspace.documents.find((d) => d.created)!.graphId;
        return {
          type: 'compose',
          baseRevision,
          complete: true,
          graphs: [
            {
              target: 'graph:' + reviewedHelperId,
              nodes: [],
              connections: [],
              updates: [{ id: 'source', settings: { text: 'Hi!' } }],
            },
          ],
        };
      }
      const output = {
        id: 'output',
        type: 'graphOutput',
        title: 'Reply',
        settings: { id: 'reply', dataType: 'string' },
      };
      return {
        type: 'compose',
        baseRevision,
        complete: true,
        graphs: [
          {
            target: 'active',
            nodes: [{ id: 'source', type: 'subGraph', title: 'Call greeting', call: 'new:greeting' }, output],
            connections: [['source', 'reply', 'output', 'value']],
          },
          {
            target: 'new:greeting',
            name: 'Greeting',
            nodes: [{ id: 'source', type: 'text', title: 'Welcome', settings: { text: 'Welcome!' } }, output],
            connections: [['source', 'output', 'output', 'value']],
          },
        ],
      };
    });
    const title = 'builder-' + scenario;
    const startNode = {
      id: 'start' as NodeId,
      type: 'text',
      title: 'Start',
      data: { text: 'original' },
      visualData: { x: 0, y: 0, width: 240 },
    };
    const item = createProjectSettingsFixture(title);
    const path = item.absolutePath;
    const siblingId = 'untouched' as GraphId;
    let contents = serializeProject({
      metadata: { id: item.id as ProjectId, title, description: '', mainGraphId: transient ? undefined : mainId },
      graphs: transient
        ? {}
        : {
            [mainId]: { metadata: { id: mainId, name: 'Main' }, nodes: existing ? [startNode] : [], connections: [] },
            ...(existing && {
              [siblingId]: {
                metadata: { id: siblingId, name: 'Unrelated' },
                nodes: [{ ...startNode, id: 'other' as NodeId }],
                connections: [],
              },
            }),
          },
    });
    // Start through the hosted load path. A recovered tab has no known save revision.
    await page.route(
      (url) => url.pathname.startsWith('/api/'),
      (route) => route.fulfill({ status: 404, json: { error: 'Isolated editor fixture' } }),
    );
    await mockHostedEditorBootstrap(page);
    await page.route('**/api/workflows/tree', (route) =>
      route.fulfill({ json: { root: '/managed/workflows', folders: [], projects: [item] } }),
    );
    await page.route('**/api/projects/load', async (route) => {
      expect(route.request().postDataJSON().path).toBe(path);
      await route.fulfill({ json: { contents, datasetsContents: null, revisionId: item.revisionId } });
    });
    await page.route('**/api/projects/save', async (route) => {
      const body = route.request().postDataJSON();
      expect(body.path).toBe(path);
      contents = body.contents;
      item.revisionId = 'saved-draft';
      await route.fulfill({ json: { path, revisionId: item.revisionId } });
    });
    await openHostedDashboardFixture(page);
    const row = page.locator('.project-row', { hasText: title });
    await row.dblclick();
    const editor = page.frameLocator('iframe.dashboard-editor-frame');
    if (!transient) await expect(editor.locator('[data-graphid="main"]')).toBeVisible();
    else await expect(editor.locator('.node-canvas')).toBeVisible();
    const button = (name: string) => editor.getByRole('button', { name, exact: true });
    const source = editor.locator('.node[data-nodeid="source"]');
    const start = editor.locator('.node[data-nodeid="start"]');
    const helper = editor.locator('.graph-item[data-folderpath="Greeting"]');
    for (const approve of existing ? [false, true] : [true]) {
      await button('Open AI Graph Builder').click();
      await editor.getByRole('checkbox', { name: 'Allow creating helper graphs' }).check();
      await editor
        .getByPlaceholder('Describe the graph to create or edit...')
        .fill('Build a greeting helper and return its reply.');
      await button('Generate').click();
      await expect(button('Apply')).toBeEnabled();
      const selector = editor.getByRole('combobox', { name: 'Review graph' });
      await selector.selectOption({ label: 'Greeting · New' });
      await expect(button('Inspect Text - Welcome')).toBeVisible();
      if (existing && approve) {
        await selector.selectOption({ label: 'Main · Modified' });
        await expect(button('Focus edits')).toBeVisible();
        await button('Fit').click();
        await button('Focus edits').click();
        await editor.getByPlaceholder('Request changes…').fill('Change the helper greeting to Hi!');
        await button('Request changes').click();
        await editor.getByRole('combobox', { name: 'Compare changes' }).selectOption({ label: 'Last AI edit' });
        await expect(editor.locator('.review-name')).toHaveText('Greeting');
        await expect(button('Inspect Text - Welcome')).toBeVisible();
        await button('Undo last AI edit').click();
        await expect(button('Undo last AI edit')).toHaveCount(0);
      }
      await expect(start).toHaveCount(existing ? 1 : 0);
      await expect(source).toHaveCount(0);
      if (!approve) {
        page.once('dialog', (dialog) => dialog.accept());
        await button('Close modal').click();
        await expect(selector).toHaveCount(0);
        await expect(helper).toHaveCount(0);
      }
    }
    await button('Apply').click();
    await button('View graph').click();
    await expect(source).toBeVisible();
    await expect(helper).toBeVisible();
    await page.keyboard.press('Control+z');
    await expect(source).toHaveCount(0);
    await expect(start).toHaveCount(existing ? 1 : 0);
    await expect(helper).toHaveCount(0);
    if (transient) await expect(editor.locator('[data-graphid="' + mainId + '"]')).toHaveCount(0);
    await page.keyboard.press('Control+y');
    await expect(source).toBeVisible();
    await expect(helper).toBeVisible();

    await editor.locator('.node-canvas').press('Control+s');
    await expect.poll(() => item.revisionId).toBe('saved-draft');
    const [saved] = deserializeProject(contents, path);
    expect(saved.metadata.mainGraphId).toBe(mainId);
    expect(Object.keys(saved.graphs)).toHaveLength(existing ? 3 : 2);
    expect(proposals).toBe(existing ? 3 : 1);
    const helperId = Object.values(saved.graphs).find((g) => g.metadata?.name === 'Greeting')?.metadata?.id;
    expect(helperId).toBeTruthy();
    if (existing) expect(helperId).toBe(reviewedHelperId);
    expect(saved.graphs[mainId]!.nodes.find((n) => n.type === 'subGraph')?.data).toMatchObject({ graphId: helperId });
    expect(saved.graphs[helperId!]!.metadata?.name).toBe('Greeting');
    if (existing) expect(saved.graphs[siblingId]!.nodes).toMatchObject([{ id: 'other', data: { text: 'original' } }]);

    const tab = editor.locator('.projects-container .project', { hasText: title });
    await expect(tab).not.toHaveClass(/has-unsaved-changes/);
    await tab.hover();
    await tab.locator('.close-project').click();
    await expect(tab).toHaveCount(0);
    const [reloaded] = await Promise.all([page.waitForResponse('**/api/projects/load'), row.dblclick()]);
    expect(reloaded.ok()).toBe(true);
    await expect(source.locator('.title-text-label')).toHaveText('Subgraph - Call greeting');
    await helper.click();
    await expect(source).toContainText('Welcome!');
  });
}
