import { expect, test, type Page } from '@playwright/test';
import {
  deserializeProject,
  serializeProject,
  type GraphId,
  type NodeId,
  type ProjectId,
} from '@valerypopoff/rivet2-core';
import * as YAML from 'yaml';
import {
  mockHostedEditorBootstrap,
  openHostedDashboardFixture,
  openNodeTestProject,
} from './helpers/hostedEditorObserve';
import { createProjectSettingsFixture } from './helpers/projectSettingsObserve';

test('Transactional Graph Builder starts with the narrowest scope and forgets extra grants on close', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem('graphBuilderAi', JSON.stringify({ implementationMode: 'plan-b' })),
  );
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
    ],
    { extraGraphs: [{ id: 'helper', name: 'Helper' }] },
  );

  const open = editor.getByRole('button', { name: 'Open AI Graph Builder' });
  await open.click();
  const current = editor.getByRole('radio', { name: 'Current graph' });
  const additional = editor.getByRole('radio', { name: 'Additional graphs' });
  await expect(current).toBeChecked();
  const create = editor.getByRole('checkbox', { name: 'Allow creating helper graphs' });
  await expect(create).not.toBeChecked();
  await create.check();
  await editor.getByPlaceholder('Describe the graph to create or edit...').fill('Update the prompt');
  const generate = editor.getByRole('button', { name: 'Generate', exact: true });
  await expect(generate).toBeEnabled();
  const testExamples = editor.getByText('Test examples (optional)', { exact: false });
  await testExamples.click();
  const examples = editor.getByLabel('Test examples JSON');
  await examples.fill('[{"inputs":{},"outputs":{}}]');
  await expect(generate).toBeDisabled();
  await expect(examples).toHaveAttribute('aria-invalid', 'true');
  await examples.fill('[{"inputs":{},"outputs":{"output":"Hello"}}]');
  await expect(generate).toBeEnabled();
  await additional.check();
  await expect(generate).toBeDisabled();
  const picker = editor.getByRole('combobox', { name: 'Additional graphs to edit' });
  await picker.fill('Helper');
  await picker.press('Enter');
  await expect(generate).toBeEnabled();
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
  await expect(create).toHaveCount(0);
  await testExamples.click();
  await expect(examples).toHaveValue('');
  await current.check();
  await expect(create).not.toBeChecked();
  await expect(current).toBeChecked();
});

async function mockBuilder(
  page: Page,
  respond: (turn: {
    draftRevision: number;
    workspace: {
      activeDocument: { path: string; content: string };
      documents: Array<{ name: string; path: string; graphId: string; created?: boolean }>;
    };
    contextResults: Array<{ payload: { contents: string } }>;
  }) => object,
) {
  await page.addInitScript(() => {
    localStorage.setItem('graphBuilderAi', JSON.stringify({ implementationMode: 'plan-b' }));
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

test('review and refine one private draft before applying it in a single undo step', async ({ page }) => {
  let calls = 0;
  await mockBuilder(page, (turn) => {
    const { path, content } = turn.workspace.activeDocument;
    const step = ++calls;
    let decision: object;
    if (step === 1) {
      decision = { type: 'clarify', question: 'What should the prompt say?' };
    } else if (step === 2 || step === 4) {
      const document = YAML.parse(content);
      const { nodes, connections } = document.graph;
      nodes[0].data.text = step === 2 ? 'updated-marker' : 'final-marker';
      if (step === 2) {
        nodes.push({
          id: 'result',
          type: 'graphOutput',
          title: 'Result',
          data: { id: 'result', dataType: 'string' },
          visualData: { x: 510, y: 120, width: 220 },
        });
        connections.push({ outputNodeId: 'prompt', outputId: 'output', inputNodeId: 'result', inputId: 'value' });
      }
      decision = {
        type: 'replace-document',
        baseRevision: turn.draftRevision,
        path,
        content: YAML.stringify(document),
      };
    } else {
      decision = { type: 'ready', summary: 'Ready.' };
    }
    return decision;
  });
  const editor = await openNodeTestProject(page, 'builder-review', [
    {
      id: 'prompt',
      type: 'text',
      title: 'Prompt',
      data: { text: 'start-marker' },
      visualData: { x: 100, y: 120, width: 260 },
    },
  ]);
  const node = editor.locator('.node[data-nodeid="prompt"]');
  await expect(node).toContainText('start-marker');
  const button = (name: string) => editor.getByRole('button', { name, exact: true });
  const output = editor.locator('.node[data-nodeid="result"]');
  await button('Open AI Graph Builder').click();
  await editor
    .getByPlaceholder('Describe the graph to create or edit...')
    .fill('Update the prompt and connect it to an output');
  await button('Generate').click();
  await expect(editor.getByRole('log', { name: 'Graph Builder messages' })).toContainText(
    'What should the prompt say?',
  );
  await editor.getByPlaceholder('Answer Rivet…').fill('updated-marker');
  await button('Send answer').click();
  await expect(button('Apply')).toBeEnabled();
  await expect(button('Request changes')).toBeInViewport({ ratio: 0.98 });
  await expect(button('Graph')).toBeInViewport({ ratio: 0.98 });
  await expect(button('Inspect Result')).toBeVisible();
  const comparison = editor.locator('.project-compare-monaco-diff-editor');
  await editor.getByRole('button', { name: /Inspect Prompt .*output.*Result.*value/ }).press('Enter');
  await expect(comparison).toContainText('inputNodeId');
  await button('Graph').click();
  await button('Inspect Prompt').click();
  await expect(comparison).toContainText('start-marker');
  await expect(comparison).toContainText('updated-marker');
  await button('Checks').click();
  await expect(editor.getByText(/Behavior unverified/)).toBeVisible();
  const followUp = editor.getByPlaceholder('Request changes…');
  await followUp.fill('Change it to final-marker');
  await expect(button('Apply')).toBeDisabled();
  await followUp.press('Control+Enter');
  await expect(editor.getByText(/Private draft · Revision 2/)).toBeVisible();
  await button('Changes').click();
  await expect(comparison).toContainText('start-marker');
  await expect(comparison).toContainText('final-marker');
  await expect(node).toContainText('start-marker');
  await expect(output).toHaveCount(0);
  await button('Apply').click();
  await button('View graph').click();
  await expect(node).toContainText('final-marker');
  await expect(output).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(output).toHaveCount(0);
  await expect(node).toContainText('start-marker');
  expect(calls).toBe(5);
});

for (const scenario of ['fresh', 'existing'] as const) {
  test('helpers survive Apply, history and reopening (' + scenario + ' project)', async ({ page }) => {
    const existing = scenario === 'existing';
    let proposals = 0;
    await mockBuilder(page, ({ draftRevision: baseRevision }) => {
      proposals++;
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
    const mainId = 'main' as GraphId;
    const siblingId = 'untouched' as GraphId;
    let contents = serializeProject({
      metadata: { id: item.id as ProjectId, title, description: '', mainGraphId: mainId },
      graphs: {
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
    await expect(editor.locator('[data-graphid="main"]')).toBeVisible();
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
      if (!existing) {
        await editor.getByText('Test examples (optional)', { exact: false }).click();
        await editor.getByLabel('Test examples JSON').fill('[{"inputs":{},"outputs":{"reply":"Welcome!"}}]');
      }
      await button('Generate').click();
      await expect(button('Apply')).toBeEnabled();
      if (!existing) {
        await button('Checks').click();
        await expect(editor.getByText('Active graph passed 1 local example.', { exact: false }).first()).toBeVisible();
        await button('Graph').click();
      }
      const selector = editor.getByRole('combobox', { name: 'Review graph' });
      await selector.selectOption({ label: 'Greeting · New' });
      await expect(button('Inspect Welcome')).toBeVisible();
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
    await page.keyboard.press('Control+y');
    await expect(source).toBeVisible();
    await expect(helper).toBeVisible();

    await editor.locator('.node-canvas').press('Control+s');
    await expect.poll(() => item.revisionId).toBe('saved-draft');
    const [saved] = deserializeProject(contents, path);
    expect(saved.metadata.mainGraphId).toBe(mainId);
    expect(Object.keys(saved.graphs)).toHaveLength(existing ? 3 : 2);
    expect(proposals).toBe(existing ? 2 : 1); // One response each for the canceled and accepted previews.
    const helperId = Object.values(saved.graphs).find((g) => g.metadata?.name === 'Greeting')?.metadata?.id;
    expect(helperId).toBeTruthy();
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
    await expect(source).toContainText('Call greeting');
    await helper.click();
    await expect(source).toContainText('Welcome!');
  });
}
