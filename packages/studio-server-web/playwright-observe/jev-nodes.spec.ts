import { expect, test, type FrameLocator, type Locator, type Page } from '@playwright/test';
import { deserializeProject } from '@valerypopoff/rivet2-core';
import { authenticateIfNeeded, openProjectContextMenu, waitForDashboardReady } from './helpers/hostedEditorObserve';
import type { WorkflowProjectItem, WorkflowTreeResponse } from '../dashboard/types';

test.use({ actionTimeout: 15_000 });

const projectName = 'Hosted Decision AI node migration';
const projectPath = `/workflows/${projectName}.rivet-project`;

const fixture = `version: 4
data:
  metadata:
    id: hosted-jev-node-family
    title: "${projectName}"
    description: ""
    mainGraphId: main
  graphs:
    main:
      metadata:
        id: main
        name: Main Graph
      nodes:
        '[choice]:jevChoiceQuestion "Jev Choice Question"':
          data:
            questionId: route
            instructions: "Route {{subject}}"
            options:
              - key: sales
                value: Sales questions
              - key: support
                value: Support questions
          visualData: 160/180/300/null//
          outgoingConnections: []
        '[evaluate]:jevEvaluate "Jev Evaluate"':
          data:
            model: jev-latest
            timeoutMs: 30000
          visualData: 600/180/280/null//
          outgoingConnections: []
        '[image]:image "Image"':
          data:
            useDataInput: false
            mediaType: image/png
            useMediaTypeInput: false
          visualData: 160/500/250/null//
          outgoingConnections: []
  plugins:
    - type: built-in
      id: typesafe
      name: TypeSafe AI (Jev)
  references: []
`;

const project: WorkflowProjectItem = {
  id: 'hosted-jev-node-family',
  projectMetadataId: 'hosted-jev-node-family',
  name: projectName,
  fileName: `${projectName}.rivet-project`,
  relativePath: `${projectName}.rivet-project`,
  absolutePath: projectPath,
  updatedAt: '2026-09-19T00:00:00.000Z',
  settings: { status: 'unpublished', endpointName: '', lastPublishedAt: null, publishedWebApps: [] },
};

async function openFixture(page: Page, contents = fixture): Promise<FrameLocator> {
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/config' && request.method() === 'GET') {
      await route.fulfill({
        json: {
          executorWsUrl: 'ws://127.0.0.1:8081/ws/executor/internal',
          remoteDebuggerDefaultWs: 'ws://127.0.0.1:8081/ws/latest-debugger',
          publishedWorkflowsBasePath: '/workflows',
          latestWorkflowsBasePath: '/workflows-latest',
          publishedAppsBasePath: '/apps',
          latestAppsBasePath: '/apps-latest',
          webAppsAuthMode: 'ui-gate',
        },
      });
    } else if (path === '/api/workflows/evaluation-runs/library' && request.method() === 'GET') {
      await route.fulfill({
        json: {
          revision: 0,
          resourceVersions: { suites: {}, datasets: {} },
          library: {
            version: 1,
            data: { version: 1, suites: [], baselines: [] },
            datasets: [],
            migratedLegacyProjectIds: [],
          },
        },
      });
    } else if (path === '/api/workflows/tree' && request.method() === 'GET') {
      const tree: WorkflowTreeResponse = {
        root: '/workflows',
        sync: { epoch: 'jev', revision: 0 },
        folders: [],
        projects: [project],
      };
      await route.fulfill({ json: tree });
    } else if (path === '/api/projects/load' && request.method() === 'POST') {
      await route.fulfill({ json: { contents, datasetsContents: null, revisionId: null } });
    } else if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
      await route.abort('blockedbyclient');
    } else {
      await route.fallback();
    }
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);
  await page.locator('.project-row', { hasText: projectName }).dblclick();
  const editor = page.frameLocator('iframe.dashboard-editor-frame');
  await expect(editor.getByRole('dialog').filter({ hasText: 'Project Plugins Not Installed' })).toHaveCount(0);
  await expect(editor.locator('.node[data-nodeid="choice"]')).toBeVisible({ timeout: 60_000 });
  return editor;
}

async function selectQuestionType(editor: FrameLocator, questionType: 'Noul' | 'Choice' | 'Score') {
  const selector = editor.getByRole('group', { name: 'Question type', exact: true });
  const option = selector.getByRole('button', { name: questionType, exact: true });

  await option.click();
  await expect(option).toHaveAttribute('aria-pressed', 'true');
}

async function selectDecisionModel(editor: FrameLocator, label: string) {
  const selector = editor.getByRole('combobox', { name: 'Model', exact: true });
  await selector.fill(label);
  // This Atlaskit version renders portaled menu choices without option roles.
  // The last exact label is the menu choice, after any current selected label.
  await editor.getByText(label, { exact: true }).last().click();
  const field = editor.locator('.row.custom').filter({ has: selector });
  await expect(field.getByText(label, { exact: true })).toBeVisible();
}

async function expectSubQPricing(editor: FrameLocator) {
  const toggle = editor.locator('button.collapsible-panel-toggle').filter({ hasText: /^Token pricing$/ });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  const prices = editor.getByLabel('Default token prices');
  await expect(prices).toContainText('Text input: $0.04');
  await expect(prices).toContainText('Image input: $0.08');
  await expect(prices).toContainText('Output: $0');
  await expect(prices).toContainText('Image Cost stays unknown without a text/image token breakdown.');
}

function classifierSection(editor: FrameLocator, heading: 'Instructions' | 'Criteria') {
  return editor.getByRole('heading', { name: heading, exact: true }).locator('..');
}

test('Decision AI Profile defaults to a half-second response deadline', async ({ page }) => {
  const contents = fixture.replace(
    "        '[evaluate]:jevEvaluate",
    `        '[default-profile]:classifierProfile "Classifier Profile"':
          data:
            provider: jev
          visualData: 500/450/300/null//
          outgoingConnections: []
        '[evaluate]:jevEvaluate`,
  );
  const editor = await openFixture(page, contents);
  await editor.locator('.node[data-nodeid="default-profile"] button.edit-button').dispatchEvent('click');
  await editor
    .locator('button.collapsible-panel-toggle')
    .filter({ hasText: /^Model$/ })
    .click();
  await expect(editor.getByText(/Jev images are experimental: use still PNG\/JPEG/)).toBeVisible();
  await editor
    .locator('button.collapsible-panel-toggle')
    .filter({ hasText: /^Decision AI profile suspension$/ })
    .click();
  await editor.getByText('Enable automatic suspension', { exact: true }).click();
  await expect(editor.getByRole('spinbutton', { name: 'Response timeout, seconds', exact: true })).toHaveValue('0.5');
});

test('Decision AI configuration exports a wired profile and suspension administration is family scoped', async ({
  page,
}) => {
  const editor = await openFixture(page);
  const evaluate = editor.locator('.node[data-nodeid="evaluate"]');
  await evaluate.locator('button.edit-button').dispatchEvent('click');
  await expect(editor.getByRole('group', { name: 'Decision AI configuration source' })).toBeVisible();
  await editor.getByRole('button', { name: 'From profile', exact: true }).click();
  await expect(evaluate.locator('.port-label', { hasText: /^Decision AI Profiles$/ })).toHaveCount(1);
  await expect(editor.getByRole('group', { name: 'API key source' })).toHaveCount(0);
  const overallTimeout = editor.getByRole('spinbutton', { name: 'Overall timeout (seconds)', exact: true });
  await expect(overallTimeout).toHaveCount(0);
  await editor.getByRole('button', { name: 'Inline', exact: true }).click();
  await expect(overallTimeout).toHaveCount(0);
  await expect(editor.locator('button.collapsible-panel-toggle').filter({ hasText: /^Advanced$/ })).toHaveCount(0);
  await editor.getByRole('button', { name: 'Export Decision AI settings to profile node', exact: true }).click();
  const profileNode = editor
    .locator('.node')
    .filter({ hasText: 'Decision AI Profile' })
    .filter({ has: editor.locator('.port-label', { hasText: /^Profile$/ }) });
  await expect(profileNode).toHaveCount(1);
  await expect(evaluate).toContainText('From profile');
  const profileId = await profileNode.getAttribute('data-nodeid');
  await editor.locator('body').press('ControlOrMeta+z');
  await expect(profileNode).toHaveCount(0);
  await expect(evaluate.locator('.port-label', { hasText: /^Decision AI Profiles$/ })).toHaveCount(0);
  await editor.locator('body').press('ControlOrMeta+Shift+z');
  await expect(profileNode).toHaveCount(1);
  await expect(profileNode).toHaveAttribute('data-nodeid', profileId!);
  await expect(evaluate.locator('.port-label', { hasText: /^Decision AI Profiles$/ })).toHaveCount(1);
  await expect(profileNode).toContainText('Automatic suspension: Disabled');
  await profileNode.locator('button.edit-button').dispatchEvent('click');
  await expect(editor.getByRole('group', { name: 'API key source' })).toBeVisible();
  await editor
    .locator('button.collapsible-panel-toggle')
    .filter({ hasText: /^Model$/ })
    .click();
  await editor
    .locator('button.collapsible-panel-toggle')
    .filter({ hasText: /^Decision AI profile suspension$/ })
    .click();
  await expect(editor.getByText("It's a hosted runtime capability", { exact: true })).toBeVisible();
  await expect(
    editor.getByText(
      'Requires Studio Server or a host with shared profile health. Not available in standalone Rivet.',
      {
        exact: true,
      },
    ),
  ).toBeVisible();
  await expect(
    editor.getByText(
      'Suspend this profile after provider failures or timeouts. After suspension, allow one recovery attempt.',
      {
        exact: true,
      },
    ),
  ).toBeVisible();
  const suspensionSection = editor.locator('.Collapsible').filter({
    has: editor.locator('button.collapsible-panel-toggle').filter({ hasText: /^Decision AI profile suspension$/ }),
  });
  await expect(suspensionSection.getByRole('spinbutton')).toHaveCount(0);
  const responseTimeout = suspensionSection.getByRole('spinbutton', { name: 'Response timeout, seconds', exact: true });
  await expect(editor.getByRole('spinbutton', { name: 'Response timeout, seconds', exact: true })).toHaveCount(0);
  const automaticSuspension = editor.getByRole('checkbox', { name: /^Enable automatic suspension/ });
  const suspensionToggleLabel = editor.getByText('Enable automatic suspension', { exact: true });
  await expect(automaticSuspension).not.toBeChecked();
  await expect(editor.getByRole('spinbutton', { name: 'Failure window, seconds', exact: true })).toHaveCount(0);
  await suspensionToggleLabel.click();
  await expect(automaticSuspension).toBeChecked();
  await expect(suspensionSection.getByRole('spinbutton')).toHaveCount(4);
  await expect(responseTimeout).toHaveValue('0.5'); // The removed run-node timeout is not copied into a profile.
  const failureThreshold = editor.getByRole('spinbutton', { name: 'Failures before suspension', exact: true });
  const failureWindow = editor.getByRole('spinbutton', { name: 'Failure window, seconds', exact: true });
  const suspensionDuration = editor.getByRole('spinbutton', { name: 'Suspension duration, seconds', exact: true });
  await expect(failureThreshold).toHaveValue('3');
  await expect(failureWindow).toHaveValue('300');
  await expect(suspensionDuration).toHaveValue('300');
  await expect(responseTimeout).toHaveAttribute('min', '0.001');
  await expect(responseTimeout).toHaveAttribute('step', '0.001');
  for (const seconds of ['0.001', '0.25', '0.5', '1.25', '0.25']) {
    await responseTimeout.fill(seconds);
    await responseTimeout.blur();
    await expect(responseTimeout).toHaveValue(seconds);
    expect(await responseTimeout.evaluate((input: HTMLInputElement) => input.checkValidity())).toBe(true);
  }
  for (const input of [failureWindow, suspensionDuration]) {
    await expect(input).toHaveAttribute('min', '1');
    await expect(input).toHaveAttribute('step', '1');
  }
  await expect(responseTimeout).toHaveAttribute('max', '600');
  await expect(failureWindow).toHaveAttribute('max', '86400');
  await expect(suspensionDuration).toHaveAttribute('max', '86400');
  await expect(
    editor.getByText('Batch time limit, including retries and retry waits. Minimum 0.001 s.', { exact: true }),
  ).toBeVisible();
  await expect(
    editor.getByText('Failures or timeouts within the failure window needed to suspend this profile.', { exact: true }),
  ).toBeVisible();
  await expect(
    editor.getByText('Rolling period for counting failures and timeouts.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    editor.getByText('Time to suspend this profile before one recovery attempt.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(editor.getByText('Stream inactivity timeout, seconds', { exact: true })).toHaveCount(0);
  await failureWindow.fill('120');
  await suspensionDuration.fill('240');
  await suspensionToggleLabel.click();
  await expect(automaticSuspension).not.toBeChecked();
  await expect(suspensionSection.getByRole('spinbutton')).toHaveCount(0);
  await expect(responseTimeout).toHaveCount(0);
  await expect(failureWindow).toHaveCount(0);
  await suspensionSection.screenshot({ path: test.info().outputPath('classifier-suspension-disabled.png') });
  await suspensionToggleLabel.click();
  await expect(automaticSuspension).toBeChecked();
  await expect(responseTimeout).toHaveValue('0.25');
  await expect(failureWindow).toHaveValue('120');
  await expect(suspensionDuration).toHaveValue('240');
  await editor
    .locator('button.collapsible-panel-toggle')
    .filter({ hasText: /^Decision AI profile suspension$/ })
    .click();
  await expect(suspensionSection.locator('button.collapsible-panel-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(suspensionSection.locator('.Collapsible__contentOuter')).toHaveCSS('height', '0px');
  await editor
    .locator('button.collapsible-panel-toggle')
    .filter({ hasText: /^Decision AI profile suspension$/ })
    .click();
  await expect(responseTimeout).toHaveValue('0.25');
  await suspensionSection.screenshot({ path: test.info().outputPath('classifier-suspension-enabled.png') });
  await page.keyboard.press('Escape');
  const families: string[] = [];
  let classifierHealth: unknown[] = [];
  await page.route('**/api/workflows/llm-profile-health/admin?**', async (route) => {
    const family = new URL(route.request().url()).searchParams.get('family')!;
    families.push(family);
    await route.fulfill({ json: family === 'classifier' ? classifierHealth : [] });
  });
  await page.locator('.project-row', { hasText: projectName }).click();
  await openProjectContextMenu(page);
  await page.locator('.active-project-more-button').click();
  const modal = page.locator('[data-testid="workflow-project-settings-modal"]');
  await modal.getByRole('tab', { name: 'Decision AI profile suspension', exact: true }).click();
  await expect(
    modal.getByText('No Decision AI profiles are currently suspended or awaiting recovery.', { exact: true }),
  ).toBeVisible();
  await expect.poll(() => families).toEqual(['classifier']);
  classifierHealth = [undefined, 'Classifier Profile', 'My Classifier route'].map((profileName, index) => ({
    identity: {
      key: `missing-${index}`,
      family: 'classifier',
      projectId: project.projectMetadataId,
      profileNodeId: `missing-${index}`,
      ...(profileName == null ? {} : { profileName }),
      provider: 'jev',
      model: 'jev-latest',
      configurationFingerprint: 'fixture',
    },
    state: 'open',
    failureCount: 3,
    openUntil: Date.now() + 60_000,
    updatedAt: Date.now(),
  }));
  await modal.getByRole('button', { name: 'Refresh', exact: true }).click();
  const healthRows = modal.locator('.project-settings-llm-health-row-suspended');
  await expect(healthRows).toHaveCount(3);
  await expect(healthRows.filter({ hasText: 'Decision AI Profile missing-0' })).toHaveCount(1);
  await expect(healthRows.filter({ hasText: 'Decision AI Profile' })).toHaveCount(2);
  await expect(healthRows.filter({ hasText: 'My Classifier route' })).toHaveCount(1);
  await modal.getByRole('tab', { name: 'LLM profile suspension', exact: true }).click();
  await expect(
    modal.getByText('No LLM profiles are currently suspended or awaiting recovery.', { exact: true }),
  ).toBeVisible();
  await expect.poll(() => families).toEqual(['classifier', 'classifier', 'llm']);
});

async function expectNoExtraEditorGap(control: Locator, content: Locator) {
  await expect
    .poll(async () => {
      const [controlBox, contentBox] = await Promise.all([control.boundingBox(), content.boundingBox()]);
      return controlBox && contentBox ? contentBox.y - (controlBox.y + controlBox.height) : Number.POSITIVE_INFINITY;
    })
    .toBeLessThan(30);
}

test('Decision AI Profile copy/paste preserves provider configuration and creates a new source identity', async ({
  page,
}) => {
  const editor = await openFixture(page);
  await editor.locator('.node[data-nodeid="evaluate"] button.edit-button').dispatchEvent('click');
  await editor.getByRole('button', { name: 'Export Decision AI settings to profile node', exact: true }).click();
  const profiles = editor.locator('.node').filter({ has: editor.locator('.port-label', { hasText: /^Profile$/ }) });
  await expect(profiles).toHaveCount(1);
  const first = profiles.first();
  const originalId = await first.getAttribute('data-nodeid');
  await first.locator('button.edit-button').dispatchEvent('click');
  const provider = editor.getByRole('combobox', { name: 'Provider', exact: true });
  await provider.fill('Liquid AI');
  await provider.press('Enter');
  await selectDecisionModel(editor, 'd1');
  await expect(first).toContainText('Model: d1');
  await page.keyboard.press('Escape');
  await first.locator('.node-title').click();
  await page.keyboard.press('ControlOrMeta+c');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(profiles).toHaveCount(2);
  const ids = await profiles.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-nodeid')));
  expect(ids).toContain(originalId);
  expect(new Set(ids).size).toBe(2);
  for (const profile of await profiles.all()) {
    await expect(profile).toContainText('Provider: Liquid AI');
    await expect(profile).toContainText('Model: d1');
    await expect(profile).toContainText('Automatic suspension: Disabled');
  }
});

async function expectInputToggleOnRight(field: Locator) {
  const content = field.locator(':scope > :first-child');
  const toggle = field.locator(':scope > .use-input-toggle');

  await expect(toggle).toBeVisible();
  await expect
    .poll(async () => {
      const [contentBox, toggleBox] = await Promise.all([content.boundingBox(), toggle.boundingBox()]);
      return contentBox && toggleBox ? toggleBox.x - (contentBox.x + contentBox.width) : Number.NEGATIVE_INFINITY;
    })
    .toBeGreaterThanOrEqual(8);
}

async function expectClassifierBodyUsesLlmLayout(node: Locator) {
  const sections = node.locator('.llm-node-body-section');

  await expect(node.locator('.node-body-markdown')).toHaveCount(0);
  await expect(sections).toHaveCount(3);
  await expect(sections.nth(1)).toHaveCSS('border-top-width', '1px');
  await expect(sections.nth(1)).toHaveCSS('margin-top', '8px');
  await expect(sections.nth(1)).toHaveCSS('padding-top', '8px');
}

test('Choice selection persists and keeps both criteria columns usable', async ({ page }) => {
  const editor = await openFixture(page);
  const choice = editor.locator('.node[data-nodeid="choice"]');
  await choice.hover();
  await choice.locator('button.edit-button').click({ force: true });

  await selectQuestionType(editor, 'Score');
  await expect(
    classifierSection(editor, 'Criteria').getByRole('combobox', { name: 'Criteria type', exact: true }),
  ).toBeVisible();
  await expect(editor.getByRole('combobox', { name: 'Criterion 1 type', exact: true })).toHaveCount(0);

  await selectQuestionType(editor, 'Choice');
  await expect(choice).toContainText('Type: Choice');

  const choiceCriteriaEditor = editor.locator('.row.keyValuePair');
  const firstName = choiceCriteriaEditor.getByPlaceholder('Name').first();
  const firstDescription = choiceCriteriaEditor.getByPlaceholder('Optional description').first();
  await expect(firstName).toBeVisible();
  await expect(firstDescription).toBeVisible();
  await expect
    .poll(async () => {
      const [nameBox, descriptionBox] = await Promise.all([firstName.boundingBox(), firstDescription.boundingBox()]);
      return nameBox && descriptionBox ? descriptionBox.width / nameBox.width : 0;
    })
    .toBeGreaterThan(0.8);
  await expectInputToggleOnRight(choiceCriteriaEditor);

  const instructionsSection = classifierSection(editor, 'Instructions');
  const instructionsType = instructionsSection.getByRole('combobox', { name: 'Instructions type', exact: true });
  await expect(instructionsSection.getByText('Type', { exact: true })).toHaveCount(0);
  await instructionsType.click();
  await instructionsType.fill('List of lines');
  await instructionsType.press('Enter');
  const instructionList = instructionsSection.locator('.row.stringList');
  await expect(choice).toContainText('Instructions: 1 lines');
  await expect(instructionList).toBeVisible();
  await expectNoExtraEditorGap(instructionsType, instructionList);
  await instructionList.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(instructionList.getByRole('button', { name: 'Reorder item' })).toHaveCount(2);

  await instructionsType.click();
  await instructionsType.fill('Object');
  await instructionsType.press('Enter');
  await expect(choice).toContainText('Instructions: object');
  const objectInstructions = instructionsSection.locator('.row.code');
  await expect(objectInstructions).toBeVisible();
  await expectNoExtraEditorGap(instructionsType, objectInstructions);

  await instructionsType.click();
  await instructionsType.fill('List of lines');
  await instructionsType.press('Enter');
  await expect(choice).toContainText('Instructions: 2 lines');
});

test('Decision AI Criteria input-source control stays in the trailing grid column', async ({ page }) => {
  const editor = await openFixture(page);
  const choice = editor.locator('.node[data-nodeid="choice"]');
  await choice.hover();
  await choice.locator('button.edit-button').click({ force: true });

  const criteriaSection = classifierSection(editor, 'Criteria');
  const criteriaType = criteriaSection.getByRole('combobox', { name: 'Criteria type', exact: true });
  const choiceTextCriteria = criteriaSection.locator('.row.keyValuePair.has-side-control');
  await expectInputToggleOnRight(choiceTextCriteria);

  await criteriaType.click();
  await criteriaType.fill('Object');
  await criteriaType.press('Enter');
  const choiceObjectCriteria = criteriaSection.locator('.row.custom.has-side-control');
  await expect(choiceObjectCriteria.locator('.monaco-editor')).toHaveCount(2);
  await expectInputToggleOnRight(choiceObjectCriteria);

  await selectQuestionType(editor, 'Score');
  await criteriaType.click();
  await criteriaType.fill('Text');
  await criteriaType.press('Enter');
  const scoreTextCriteria = criteriaSection.locator('.row.custom.has-side-control');
  await expect(scoreTextCriteria.getByPlaceholder('Name')).toHaveCount(2);
  await expectInputToggleOnRight(scoreTextCriteria);
});

test('Decision AI cards share the LLM Chat body layout', async ({ page }) => {
  const editor = await openFixture(page);
  const choice = editor.locator('.node[data-nodeid="choice"]');
  const evaluate = editor.locator('.node[data-nodeid="evaluate"]');

  await expectClassifierBodyUsesLlmLayout(choice);
  await expect(choice.locator('.llm-node-body-label')).toHaveText(['Type:', 'ID:', 'Criteria:']);
  await expect(choice.locator('.llm-node-body-label').first()).toHaveCSS('opacity', '0.6');

  await expect(evaluate.locator('.node-body-markdown')).toHaveCount(0);
  await expect(evaluate.locator('.llm-node-body-section')).toHaveCount(2);
  await expect(evaluate.locator('.llm-node-body-label')).toHaveText(['Provider:', 'Model:', 'Throw on non-2XX:']);
  await expect(evaluate.locator('.llm-node-body-label').first()).toHaveCSS('opacity', '0.6');
});

test('legacy Jev projects migrate to built-in Decision AI nodes without installing a plugin', async ({ page }) => {
  const editor = await openFixture(page);
  const choice = editor.locator('.node[data-nodeid="choice"]');
  await expect(choice).toContainText('Type: Choice');
  await expect(choice).toContainText('ID: route');
  await expect(choice).toContainText('Route {{subject}}');
  const choiceBodyFields = choice.locator('.llm-node-body-label');
  await expect(choiceBodyFields).toHaveText(['Type:', 'ID:', 'Criteria:']);
  await expect(choiceBodyFields.first()).toHaveCSS('opacity', '0.6');
  await expectClassifierBodyUsesLlmLayout(choice);
  await expect(choice.locator('.port-label', { hasText: /^subject$/ })).toHaveCount(1);

  await choice.hover();
  await choice.locator('button.edit-button').click({ force: true });
  await expect(editor.getByText('Question type', { exact: true })).toBeVisible();
  await expect(editor.getByText('Question ID', { exact: true })).toBeVisible();
  const instructionsSection = classifierSection(editor, 'Instructions');
  await expect(instructionsSection.getByRole('combobox', { name: 'Instructions type', exact: true })).toBeVisible();
  await expect(instructionsSection.getByText('Type', { exact: true })).toHaveCount(0);
  await expect(editor.getByRole('heading', { name: 'Criteria', exact: true })).toBeVisible();
  const choiceCriteriaEditor = editor.locator('.row.keyValuePair');
  await expect(choiceCriteriaEditor.getByPlaceholder('Name')).toHaveCount(2);
  await expect(choiceCriteriaEditor.getByPlaceholder('Optional description')).toHaveCount(2);
  await expect(editor.getByRole('button', { name: 'Reorder criterion' })).toHaveCount(2);
  await expect(editor.getByRole('button', { name: 'Add criterion', exact: true })).toBeVisible();

  await expect(editor.getByRole('group', { name: 'Question type', exact: true })).toBeVisible();
  await selectQuestionType(editor, 'Score');
  const criteriaSection = classifierSection(editor, 'Criteria');
  const criteriaType = criteriaSection.getByRole('combobox', { name: 'Criteria type', exact: true });
  await expect(criteriaType).toBeVisible();
  await expect(criteriaSection.getByText('Type', { exact: true })).toHaveCount(0);
  await expect(criteriaSection.getByText('Criterion 1', { exact: true })).toHaveCount(0);
  await expect(criteriaSection.getByPlaceholder('Name')).toHaveCount(2);
  await expect(criteriaSection.locator('.monaco-editor')).toHaveCount(0);
  await expect(editor.getByRole('combobox', { name: 'Criterion 1 type', exact: true })).toHaveCount(0);
  await expect(editor.getByRole('button', { name: 'Add criterion', exact: true })).toBeVisible();
  await criteriaType.click();
  await criteriaType.fill('List of lines');
  await criteriaType.press('Enter');
  await expect(editor.getByRole('group', { name: 'Criterion 1 lines' })).toBeVisible();
  await criteriaType.click();
  await criteriaType.fill('Object');
  await criteriaType.press('Enter');
  await expect(criteriaSection.getByText('Criterion 1 object', { exact: true })).toHaveCount(0);
  await expect(criteriaSection.locator('.editor-wrapper-wrapper').first()).toBeVisible();

  await selectQuestionType(editor, 'Noul');
  await expect(criteriaSection.getByText('true', { exact: true })).toBeVisible();
  await expect(criteriaSection.getByText('false', { exact: true })).toBeVisible();
  const trueInputToggle = editor.getByRole('button', { name: 'Use an input port for true' });
  const falseInputToggle = editor.getByRole('button', { name: 'Use an input port for false' });
  await expect(trueInputToggle).toBeVisible();
  await expect(falseInputToggle).toBeVisible();
  await trueInputToggle.click();
  await falseInputToggle.click();
  await expect(choice.locator('.port-label', { hasText: /^true$/ })).toHaveCount(1);
  await expect(choice.locator('.port-label', { hasText: /^false$/ })).toHaveCount(1);
  await expect(editor.getByText('Yes means', { exact: true })).toHaveCount(0);
  await expect(editor.getByText('No means', { exact: true })).toHaveCount(0);

  await criteriaType.click();
  await criteriaType.fill('List of lines');
  await criteriaType.press('Enter');
  await expect(criteriaSection.getByText('true', { exact: true })).toBeVisible();
  await expect(criteriaSection.getByText('false', { exact: true })).toBeVisible();

  await selectQuestionType(editor, 'Choice');
  await criteriaType.click();
  await criteriaType.fill('Text');
  await criteriaType.press('Enter');
  await expect(choice).toContainText('Type: Choice');
  const firstName = choiceCriteriaEditor.getByPlaceholder('Name').first();
  const firstDescription = choiceCriteriaEditor.getByPlaceholder('Optional description').first();
  await expect(firstName).toBeVisible();
  await expect(firstDescription).toBeVisible();
  await expect
    .poll(async () => {
      const [nameBox, descriptionBox] = await Promise.all([firstName.boundingBox(), firstDescription.boundingBox()]);
      return nameBox && descriptionBox ? descriptionBox.width / nameBox.width : 0;
    })
    .toBeGreaterThan(0.8);
  const evaluate = editor.locator('.node[data-nodeid="evaluate"]');
  await expect(evaluate.locator('.port-label', { hasText: /^Question 1$/ })).toHaveCount(1);
  await expect(evaluate.locator('.port-label', { hasText: /^Answers$/ })).toHaveCount(1);
  await expect(evaluate.locator('.port-label', { hasText: /^Cost$/ })).toHaveCount(1);
  await expect(evaluate.locator('.port-label', { hasText: /^Model$/ })).toHaveCount(0);
  await expect(evaluate).not.toContainText('Batch: one request');
  const evaluateBodyFields = evaluate.locator('.llm-node-body-label');
  await expect(evaluateBodyFields).toHaveText(['Provider:', 'Model:', 'Throw on non-2XX:']);
  await expect(evaluateBodyFields.first()).toHaveCSS('opacity', '0.6');
  await expect(evaluate).toContainText('Provider: Jev');
  await expect(evaluate).toContainText('Model: jev-latest');

  // The inspector intentionally stays open until Escape. Dispatch the next node's
  // edit action so this assertion exercises switching inspectors instead of relying
  // on page-level keyboard focus across the editor iframe.
  await evaluate.locator('button.edit-button').dispatchEvent('click');
  const modelSection = editor.getByRole('button', { name: 'Model', exact: true }).and(editor.locator('button'));
  const modelContent = modelSection
    .locator('xpath=ancestor::div[@class="Collapsible"][1]')
    .locator(':scope > .Collapsible__contentOuter');
  await expect(modelSection).toHaveAttribute('aria-expanded', 'true');
  await expect(editor.getByText('Provider', { exact: true })).toBeVisible();
  await expect(editor.getByRole('group', { name: 'API key source' })).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Automatic', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(editor.locator('input[value="typesafeApiKey"]')).toBeVisible();
  await expect(editor.locator('input[value="TYPESAFE_API_KEY"]')).toBeVisible();
  await modelSection.click();
  await expect(modelSection).toHaveAttribute('aria-expanded', 'false');
  // react-collapsible clips mounted controls rather than display:none-ing them;
  // Playwright's toBeVisible does not account for this ancestor clipping.
  await expect(modelContent).toHaveCSS('height', '0px');
  await expect(modelContent).toHaveCSS('overflow', 'hidden');
  await expect(modelContent.getByText('Provider', { exact: true })).toHaveCount(1);
  await expect(modelContent.getByRole('group', { name: 'API key source' })).toHaveCount(1);
  await modelSection.click();
  await expect(modelSection).toHaveAttribute('aria-expanded', 'true');
  await expect(editor.getByText('Provider', { exact: true })).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Automatic', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await editor.getByRole('button', { name: 'Decision AI settings', exact: true }).click();
  await expect(editor.locator('input[value="typesafeApiKey"]')).toHaveCount(0);
  await expect(editor.getByText(/Does not fall back to named or environment credentials/)).toBeVisible();
  await expect(evaluate.locator('.port-label', { hasText: /^API Key$/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await evaluate.locator('button.edit-button').dispatchEvent('click');
  await expect(editor.getByRole('button', { name: 'Decision AI settings', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await editor.getByRole('button', { name: 'Automatic', exact: true }).click();
  await expect(editor.locator('input[value="typesafeApiKey"]')).toBeVisible();
  await expect(editor.getByText('Outputs', { exact: true })).toBeVisible();
  const outputsHeading = editor.getByText('Outputs', { exact: true });
  if (
    (await outputsHeading.locator('xpath=ancestor::*[@aria-expanded][1]').getAttribute('aria-expanded')) === 'false'
  ) {
    await outputsHeading.click();
  }
  await expect(editor.getByText('Usage details', { exact: true })).toBeVisible();
  await expect(editor.getByText('Request body', { exact: true })).toBeVisible();
  await expect(editor.getByText('Response body', { exact: true })).toBeVisible();
  await editor.getByText('Usage details', { exact: true }).click();
  await expect(editor.locator('input#outputUsage')).toBeChecked();
  await editor.getByText('Request body', { exact: true }).click();
  await expect(evaluate.locator('.port-label', { hasText: /^Request body$/ })).toHaveCount(1);
  await editor.getByText('Response body', { exact: true }).click();
  await expect(evaluate.locator('.port-label', { hasText: /^Response body$/ })).toHaveCount(1);
  await expect(editor.getByText('Error behavior', { exact: true })).toBeVisible();
  const errorHeading = editor.getByText('Error behavior', { exact: true });
  if ((await errorHeading.locator('xpath=ancestor::*[@aria-expanded][1]').getAttribute('aria-expanded')) === 'false') {
    await errorHeading.click();
  }
  await expect(editor.getByText('Retry on non-200', { exact: true })).toBeVisible();
  await editor.getByText('Retry on non-200', { exact: true }).click();
  await expect(editor.getByText('Repeat times', { exact: true })).toBeVisible();
  await expect(editor.getByText('Cooldown, ms', { exact: true })).toBeVisible();
  await editor.getByRole('button', { name: 'Input port', exact: true }).click();
  await expect(evaluate.locator('.port-label', { hasText: /^API Key$/ })).toHaveCount(1);
  await expect(editor.locator('input[value="typesafeApiKey"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('Decision AI nodes are available from the built-in Decision AI add-node group', async ({ page }) => {
  const editor = await openFixture(page);
  await expect(editor.locator('.node[data-nodeid="choice"] .node-title')).toContainText('Decision AI Question');
  await expect(editor.locator('.node[data-nodeid="evaluate"] .node-title')).toContainText('Decision AI run');
  const canvas = editor.locator('.node-canvas');
  const bounds = await canvas.boundingBox();
  expect(bounds).not.toBeNull();
  await canvas.click({ button: 'right', position: { x: bounds!.width - 40, y: Math.min(500, bounds!.height - 40) } });

  const addNode = editor.locator('.context-menu-label-text', { hasText: 'Add node' });
  await expect(addNode).toHaveText('Add node');
  await addNode.hover();

  const classifierGroup = editor.getByText('Decision AI', { exact: true });
  await expect(classifierGroup).toBeVisible();
  await classifierGroup.hover();
  await expect(editor.locator('.context-menu-label-text', { hasText: 'Decision AI Question' })).toHaveText(
    'Decision AI Question',
  );
  await expect(editor.locator('.context-menu-label-text', { hasText: 'Decision AI run' })).toHaveText(
    'Decision AI run',
  );
  await expect(editor.locator('.context-menu-label-text', { hasText: 'Decision AI Profile' })).toHaveText(
    'Decision AI Profile',
  );
});

test('Liquid AI selection preserves d1 and supports d1.1 with independent credentials', async ({ page }) => {
  const editor = await openFixture(page);
  const evaluate = editor.locator('.node[data-nodeid="evaluate"]');
  const choice = editor.locator('.node[data-nodeid="choice"]');
  await evaluate.locator('button.edit-button').dispatchEvent('click');
  const provider = editor.getByRole('combobox', { name: 'Provider', exact: true });
  await provider.fill('Liquid AI');
  await provider.press('Enter');
  await expect(evaluate).toContainText('Provider: Liquid AI');
  // This migrated legacy node pins jev-latest. Switching provider must not
  // silently rewrite that explicit contract; select Liquid's default model.
  const model = editor.getByRole('textbox', { name: 'Custom model', exact: true });
  await expect(model).toHaveValue('jev-latest');
  await selectDecisionModel(editor, 'd1');
  await expect(model).toHaveCount(0);
  await expect(evaluate).toContainText('Model: d1');
  await expect(editor.locator('input[value="liquidApiKey"]')).toBeVisible();
  await expect(editor.locator('input[value="LIQUID_API_KEY"]')).toBeVisible();
  await expect(editor.locator('input[value="TYPESAFE_API_KEY"]')).toHaveCount(0);
  await expect(choice).toContainText('Type: Choice');
  await expect(choice).toContainText('Route {{subject}}');

  const programmaticName = editor.getByRole('textbox', { name: 'Programmatic API key name', exact: true });
  await programmaticName.fill('myLiquidKey');
  await programmaticName.blur();
  await provider.fill('Jev');
  await provider.press('Enter');
  await expect(editor.locator('input[value="typesafeApiKey"]')).toBeVisible();
  await expect(evaluate).toContainText('Model: d1');
  await expect(model).toHaveValue('d1');
  await provider.fill('Liquid AI');
  await provider.press('Enter');
  await expect(programmaticName).toHaveValue('myLiquidKey');
  await expect(evaluate).toContainText('Model: d1');
  await expect(
    editor.getByText('Images belong in shared State, not Question Instructions.', { exact: true }),
  ).toBeVisible();
  await selectDecisionModel(editor, 'd1.1');
  await expect(evaluate).toContainText('Model: d1.1');
  await editor.getByRole('button', { name: 'Export Decision AI settings to profile node', exact: true }).click();
  const profile = editor.locator('.node').filter({ has: editor.locator('.port-label', { hasText: /^Profile$/ }) });
  await expect(profile).toHaveCount(1);
  await expect(profile).toContainText('Provider: Liquid AI');
  await expect(profile).toContainText('Model: d1.1');
  await profile.locator('button.edit-button').dispatchEvent('click');
  await expect(
    editor
      .locator('.row.custom')
      .filter({ has: editor.getByRole('combobox', { name: 'Model', exact: true }) })
      .getByText('d1.1', { exact: true }),
  ).toBeVisible();
});

test('OpenAI Decisions selection exposes its model, credentials and single multimodal State input', async ({
  page,
}) => {
  const editor = await openFixture(page);
  const evaluate = editor.locator('.node[data-nodeid="evaluate"]');
  const choice = editor.locator('.node[data-nodeid="choice"]');
  await expect(evaluate.locator('.port-label', { hasText: /^Images$/ })).toHaveCount(0);
  await expect(evaluate.locator('.port-label', { hasText: /^State$/ })).toHaveCount(1);
  await expect(choice.locator('.port-label', { hasText: /^Images$/ })).toHaveCount(0);
  await evaluate.locator('button.edit-button').dispatchEvent('click');
  const provider = editor.getByRole('combobox', { name: 'Provider', exact: true });
  await provider.fill('OpenAI');
  await provider.press('Enter');
  const model = editor.getByRole('textbox', { name: 'Custom model', exact: true });
  await expect(model).toHaveValue('jev-latest');
  await selectDecisionModel(editor, 'gpt-6-luna');
  await expect(evaluate).toContainText('Provider: OpenAI');
  await expect(evaluate).toContainText('Model: gpt-6-luna');
  await expect(editor.locator('input[value="openAiApiKey"]')).toBeVisible();
  await expect(editor.locator('input[value="OPENAI_API_KEY"]')).toBeVisible();
  await expect(editor.locator('input[value="LIQUID_API_KEY"]')).toHaveCount(0);
  await choice.locator('button.edit-button').dispatchEvent('click');
  await expect(editor.getByText('Question images', { exact: true })).toHaveCount(0);
  await expect(editor.locator('input#useImagesInput')).toHaveCount(0);
  await expect(choice).toContainText('Route {{subject}}');
  await expect(choice.locator('.port-label', { hasText: /^Images$/ })).toHaveCount(0);
});

for (const { label, defaultModel, modelLabel, keyName, environmentVariable } of [
  {
    label: 'OpenRouter',
    defaultModel: 'microsoft/microsoft-decision-1',
    modelLabel: 'Microsoft Decision-1 (9b)',
    keyName: 'openRouterApiKey',
    environmentVariable: 'OPENROUTER_API_KEY',
  },
  {
    label: 'Perplexity',
    defaultModel: 'pplx-decider-v1.1-27b',
    modelLabel: 'pplx-decider-v1.1 (27b)',
    keyName: 'perplexityApiKey',
    environmentVariable: 'PERPLEXITY_API_KEY',
  },
  {
    label: 'SubQ',
    defaultModel: 'subq-snap-1.3',
    modelLabel: 'Snap 1.3',
    keyName: 'subqApiKey',
    environmentVariable: 'SUBQ_API_KEY',
  },
  {
    label: 'Baseten',
    defaultModel: 'decision-models/baseten-elephant-9b-latest',
    modelLabel: 'Elephant-1 (9b)',
    keyName: 'basetenApiKey',
    environmentVariable: 'BASETEN_API_KEY',
  },
])
  test(`${label} selection and extraction preserve model IDs and saved credentials`, async ({ page }) => {
    const editor = await openFixture(page);
    const evaluate = editor.locator('.node[data-nodeid="evaluate"]');
    await evaluate.locator('button.edit-button').dispatchEvent('click');
    const provider = editor.getByRole('combobox', { name: 'Provider', exact: true });
    await provider.fill(label);
    await provider.press('Enter');
    const model = editor.getByRole('textbox', { name: 'Custom model', exact: true });
    await expect(model).toHaveValue('jev-latest');
    if (label === 'Baseten') {
      await expect(
        editor.getByText('Images belong in shared State, not Question Instructions.', { exact: true }),
      ).toBeVisible();
      await selectDecisionModel(editor, 'Mammoth-1 (27b)');
      await expect(evaluate).toContainText('Model: decision-models/baseten-mammoth-27b-latest');
      await selectDecisionModel(editor, 'Joey-1 (2b)');
      await expect(evaluate).toContainText('Model: decision-models/baseten-joey-2b-latest');
    }
    await expect(editor.locator(`input[value="${keyName}"]`)).toBeVisible();
    await expect(editor.locator(`input[value="${environmentVariable}"]`)).toBeVisible();
    await selectDecisionModel(editor, modelLabel);
    await expect(evaluate).toContainText(`Model: ${defaultModel}`);
    if (label === 'SubQ') await expectSubQPricing(editor);
    await editor.getByRole('button', { name: 'Export Decision AI settings to profile node', exact: true }).click();
    const profile = editor.locator('.node').filter({ has: editor.locator('.port-label', { hasText: /^Profile$/ }) });
    await expect(profile).toHaveCount(1);
    await expect(profile).toContainText(`Provider: ${label}`);
    await expect(profile).toContainText(`Model: ${defaultModel}`);
    await profile.locator('button.edit-button').dispatchEvent('click');
    await expect(
      editor
        .locator('.row.custom')
        .filter({ has: editor.getByRole('combobox', { name: 'Model', exact: true }) })
        .getByText(modelLabel, { exact: true }),
    ).toBeVisible();
    if (label === 'Baseten') {
      await selectDecisionModel(editor, 'Joey-1 (2b)');
      await expect(profile).toContainText('Model: decision-models/baseten-joey-2b-latest');
    }
    if (label === 'SubQ') await expectSubQPricing(editor);
    await page.keyboard.press('Escape');
    await editor.getByRole('button', { name: 'Menu', exact: true }).click();
    await editor.getByRole('menuitem', { name: 'Rivet settings', exact: true }).click();
    const settings = editor.getByTestId('settings-modal');
    await settings.getByRole('button', { name: 'Decision AI', exact: true }).click();
    const key = settings.getByLabel(`${label} API Key`, { exact: true });
    await expect(key).toHaveAttribute('type', 'password');
    await key.fill('fixture-key');
    await expect(key).toHaveValue('fixture-key');
    await expect(settings.getByLabel(/resource endpoint/)).toHaveCount(0);
    await settings.getByRole('button', { name: 'Close modal', exact: true }).click();
    await editor.getByRole('button', { name: 'Menu', exact: true }).click();
    await editor.getByRole('menuitem', { name: 'Rivet settings', exact: true }).click();
    await settings.getByRole('button', { name: 'Decision AI', exact: true }).click();
    await expect(settings.getByLabel(`${label} API Key`, { exact: true })).toHaveValue('fixture-key');
    await settings.getByRole('button', { name: 'Close modal', exact: true }).click();
  });

for (const version of ['1.1', '1.2']) {
  test(`saved SubQ Snap ${version} stays deprecated and can switch to Snap 1.3 in run and Profile editors`, async ({
    page,
  }) => {
    const editor = await openFixture(
      page,
      fixture
        .replace('\'[evaluate]:jevEvaluate "Jev Evaluate"\'', '\'[evaluate]:classifierEvaluate "Decision AI run"\'')
        .replace('model: jev-latest', `provider: subq\n            model: subq-snap-${version}`),
    );
    const evaluate = editor.locator('.node[data-nodeid="evaluate"]');
    await expect(evaluate).toContainText(`Model: subq-snap-${version}`);
    await evaluate.locator('button.edit-button').dispatchEvent('click');
    await expect(editor.getByText(`Snap ${version} (deprecated)`, { exact: true })).toBeVisible();
    await expect(editor.locator('.projects-container .project.active')).not.toHaveClass(/\bhas-unsaved-changes\b/);
    await editor.getByRole('button', { name: 'Export Decision AI settings to profile node', exact: true }).click();
    const profile = editor.locator('.node').filter({ has: editor.locator('.port-label', { hasText: /^Profile$/ }) });
    await expect(profile).toContainText(`Model: subq-snap-${version}`);
    await profile.locator('button.edit-button').dispatchEvent('click');
    await expect(editor.getByText(`Snap ${version} (deprecated)`, { exact: true })).toBeVisible();
    await selectDecisionModel(editor, 'Snap 1.3');
    await expect(profile).toContainText('Model: subq-snap-1.3');
    await evaluate.locator('button.edit-button').dispatchEvent('click');
    await editor.getByRole('button', { name: 'Inline', exact: true }).click();
    await selectDecisionModel(editor, 'Snap 1.3');
    await expect(evaluate).toContainText('Model: subq-snap-1.3');
  });
}

for (const savedModel of ['missing', 'blank']) {
  test(`Decision AI selects an implicit default with ${savedModel} Model in run and Profile menus`, async ({
    page,
  }) => {
    const editor = await openFixture(
      page,
      fixture.replace('model: jev-latest', savedModel === 'missing' ? '' : 'model: ""'),
    );
    const evaluate = editor.locator('.node[data-nodeid="evaluate"]');
    await evaluate.locator('button.edit-button').dispatchEvent('click');
    await expect(editor.locator('.projects-container .project.active')).not.toHaveClass(/\bhas-unsaved-changes\b/);
    for (const mode of ['inline', 'profile']) {
      if (mode === 'profile') {
        await editor.getByRole('button', { name: 'Export Decision AI settings to profile node', exact: true }).click();
        const profile = editor
          .locator('.node')
          .filter({ has: editor.locator('.port-label', { hasText: /^Profile$/ }) });
        await profile.locator('button.edit-button').dispatchEvent('click');
      }
      for (const [providerName, modelLabel] of [
        ['Jev', 'jev-latest'],
        ['Liquid AI', 'd1'],
        ['OpenAI', 'gpt-6-luna'],
        ['OpenRouter', 'Microsoft Decision-1 (9b)'],
        ['Perplexity', 'pplx-decider-v1.1 (27b)'],
        ['SubQ', 'Snap 1.3'],
        ['Baseten', 'Elephant-1 (9b)'],
      ] as const) {
        const provider = editor.getByRole('combobox', { name: 'Provider', exact: true });
        await provider.fill(providerName);
        await provider.press('Enter');
        const model = editor.getByRole('combobox', { name: 'Model', exact: true });
        const row = editor.locator('.row.custom').filter({ has: model });
        await expect(row.getByText(modelLabel, { exact: true })).toBeVisible();
        await expect(editor.getByRole('textbox', { name: 'Custom model', exact: true })).toHaveCount(0);
        await model.click();
        await expect(editor.getByText(/^Default \(/)).toHaveCount(0);
        // One selected label and one menu choice, even for an empty saved Model.
        await expect(editor.getByText(modelLabel, { exact: true })).toHaveCount(2);
        await model.press('Escape');
      }
    }
  });
}

test('Decision AI forgets empty Custom editing mode across provider round trips', async ({ page }) => {
  const editor = await openFixture(page, fixture.replace('model: jev-latest', 'model: ""'));
  const evaluate = editor.locator('.node[data-nodeid="evaluate"]');
  await evaluate.locator('button.edit-button').dispatchEvent('click');
  for (const mode of ['inline', 'profile']) {
    if (mode === 'profile') {
      await editor.getByRole('button', { name: 'Export Decision AI settings to profile node', exact: true }).click();
      const profile = editor.locator('.node').filter({ has: editor.locator('.port-label', { hasText: /^Profile$/ }) });
      await profile.locator('button.edit-button').dispatchEvent('click');
    }
    await selectDecisionModel(editor, 'Custom model…');
    const custom = editor.getByRole('textbox', { name: 'Custom model', exact: true });
    await custom.fill('temporary-model');
    await custom.fill('');
    for (const [providerName, modelLabel] of [
      ['Liquid AI', 'd1'],
      ['Jev', 'jev-latest'],
    ] as const) {
      const provider = editor.getByRole('combobox', { name: 'Provider', exact: true });
      await provider.fill(providerName);
      await provider.press('Enter');
      await expect(custom).toHaveCount(0);
      const model = editor.getByRole('combobox', { name: 'Model', exact: true });
      await expect(
        editor.locator('.row.custom').filter({ has: model }).getByText(modelLabel, { exact: true }),
      ).toBeVisible();
    }
    await selectDecisionModel(editor, 'Custom model…');
    await custom.fill('private-model');
    const provider = editor.getByRole('combobox', { name: 'Provider', exact: true });
    for (const providerName of ['Liquid AI', 'Jev']) {
      await provider.fill(providerName);
      await provider.press('Enter');
      await expect(custom).toHaveValue('private-model');
    }
    await custom.fill('');
  }
});

test('Joey model IDs and labels survive saving and reloading run and Profile settings', async ({ page }) => {
  const editor = await openFixture(page);
  let savedContents = fixture;
  let saves = 0;
  await page.route('**/api/projects/save', async (route) => {
    const body = route.request().postDataJSON() as { path: string; contents: string };
    expect(body.path).toBe(projectPath);
    savedContents = body.contents;
    saves++;
    await route.fulfill({ json: { path: projectPath, revisionId: 'model-save' } });
  });
  await page.route('**/api/projects/load', (route) =>
    route.fulfill({ json: { contents: savedContents, datasetsContents: null, revisionId: 'model-save' } }),
  );
  const evaluate = editor.locator('.node[data-nodeid="evaluate"]');
  await evaluate.locator('button.edit-button').dispatchEvent('click');
  const provider = editor.getByRole('combobox', { name: 'Provider', exact: true });
  await provider.fill('Baseten');
  await provider.press('Enter');
  await selectDecisionModel(editor, 'Joey-1 (2b)');
  await editor.getByRole('button', { name: 'Export Decision AI settings to profile node', exact: true }).click();
  await page.getByRole('button', { name: 'Save current project', exact: true }).click();
  await expect.poll(() => saves).toBe(1);
  await expect(page.locator('.active-project-save-button')).toHaveCount(0);
  const [savedProject] = deserializeProject(savedContents);
  const modelNodes = savedProject.graphs.main!.nodes.filter((node) =>
    ['classifierEvaluate', 'classifierProfile'].includes(node.type),
  );
  expect(modelNodes).toHaveLength(2);
  for (const node of modelNodes)
    expect(node.data).toMatchObject({ provider: 'baseten', model: 'decision-models/baseten-joey-2b-latest' });
  expect(savedContents).not.toContain('Joey-1 (2b)');
  expect(savedContents).not.toContain('__rivet_custom_model__');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await authenticateIfNeeded(page);
  await waitForDashboardReady(page);
  await expect(evaluate).toBeVisible({ timeout: 60_000 });
  const profile = editor.locator('.node').filter({ has: editor.locator('.port-label', { hasText: /^Profile$/ }) });
  await profile.locator('button.edit-button').dispatchEvent('click');
  const model = editor.getByRole('combobox', { name: 'Model', exact: true });
  await expect(
    editor.locator('.row.custom').filter({ has: model }).getByText('Joey-1 (2b)', { exact: true }),
  ).toBeVisible();
  await expect(editor.getByRole('textbox', { name: 'Custom model', exact: true })).toHaveCount(0);
  await evaluate.locator('button.edit-button').dispatchEvent('click');
  await editor.getByRole('button', { name: 'Inline', exact: true }).click();
  await expect(
    editor.locator('.row.custom').filter({ has: model }).getByText('Joey-1 (2b)', { exact: true }),
  ).toBeVisible();
});

test('Decision AI model selectors preserve custom names and input ports across all providers', async ({ page }) => {
  const editor = await openFixture(page);
  const evaluate = editor.locator('.node[data-nodeid="evaluate"]');
  await evaluate.locator('button.edit-button').dispatchEvent('click');
  const modelMenu = editor.getByRole('combobox', { name: 'Model', exact: true });
  await modelMenu.click();
  await expect(modelMenu).toHaveAttribute('aria-expanded', 'true');
  await modelMenu.press('Escape');
  await expect(modelMenu).toBeVisible();
  await expect(modelMenu).toHaveAttribute('aria-expanded', 'false');
  await modelMenu.press('Escape');
  await expect(modelMenu).toHaveCount(0);
  await evaluate.locator('button.edit-button').dispatchEvent('click');
  for (const [providerName, defaultModel, models] of [
    ['Jev', 'jev-latest', ['jev-latest', 'jev-preview', 'jev-1.14.0', 'jev-1.13.0']],
    ['Liquid AI', 'd1', ['d1', 'd1.1']],
    ['OpenAI', 'gpt-6-luna', ['gpt-6-luna']],
    ['OpenRouter', 'microsoft/microsoft-decision-1', ['Microsoft Decision-1 (9b)']],
    ['Perplexity', 'pplx-decider-v1.1-27b', ['pplx-decider-v1.1 (27b)', 'pplx-decider-v1 (27b)']],
    ['SubQ', 'subq-snap-1.3', ['Snap 1.3', 'Snap 1.2 (deprecated)', 'Snap 1.1 (deprecated)']],
    ['Baseten', 'decision-models/baseten-elephant-9b-latest', ['Elephant-1 (9b)', 'Mammoth-1 (27b)', 'Joey-1 (2b)']],
  ] as const) {
    const provider = editor.getByRole('combobox', { name: 'Provider', exact: true });
    await provider.fill(providerName);
    await provider.press('Enter');
    for (const label of models) {
      await selectDecisionModel(editor, label);
      await expect(editor.getByRole('textbox', { name: 'Custom model', exact: true })).toHaveCount(0);
    }
    const previousBody = await evaluate.innerText();
    await selectDecisionModel(editor, 'Custom model…');
    const custom = editor.getByRole('textbox', { name: 'Custom model', exact: true });
    await expect(custom).not.toHaveValue('');
    // Choosing Custom is a UI action, not a magic model ID or an erased value.
    await expect.poll(() => evaluate.innerText()).toBe(previousBody);
    const authored = `custom-${providerName.replaceAll(' ', '-')}-vNext`;
    await custom.fill(authored);
    await expect(evaluate).toContainText(`Model: ${authored}`);
    await page.keyboard.press('Escape');
    await evaluate.locator('button.edit-button').dispatchEvent('click');
    await expect(custom).toHaveValue(authored);
    const inputToggle = editor.getByRole('button', { name: 'Use an input port for Model', exact: true });
    await inputToggle.click();
    await expect(inputToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(evaluate.locator('.port-label', { hasText: /^Model$/ })).toHaveCount(1);
    await inputToggle.click();
    await expect(custom).toHaveValue(authored);
    await selectDecisionModel(editor, models[0]);
    await expect(custom).toHaveCount(0);
    await expect(evaluate).toContainText(`Model: ${defaultModel}`);
  }
  await selectDecisionModel(editor, 'Custom model…');
  await editor.getByRole('textbox', { name: 'Custom model', exact: true }).fill('custom-profile-model');
  await editor.getByRole('button', { name: 'Export Decision AI settings to profile node', exact: true }).click();
  const profile = editor.locator('.node').filter({ has: editor.locator('.port-label', { hasText: /^Profile$/ }) });
  await expect(profile).toHaveCount(1);
  await expect(profile).toContainText('Model: custom-profile-model');
  await profile.locator('button.edit-button').dispatchEvent('click');
  await expect(editor.getByRole('textbox', { name: 'Custom model', exact: true })).toHaveValue('custom-profile-model');
});

test('A saved custom Decision AI model stays editable through blank and known-model prefixes', async ({ page }) => {
  const editor = await openFixture(page, fixture.replace('model: jev-latest', 'model: jev-saved-custom'));
  const evaluate = editor.locator('.node[data-nodeid="evaluate"]');
  await evaluate.locator('button.edit-button').dispatchEvent('click');
  const custom = editor.getByRole('textbox', { name: 'Custom model', exact: true });
  await expect(custom).toHaveValue('jev-saved-custom');
  await expect(editor.locator('.projects-container .project.active')).not.toHaveClass(/\bhas-unsaved-changes\b/);
  await custom.fill('');
  await expect(custom).toBeVisible();
  await expect(custom).toBeFocused();
  // Typing crosses the exact known alias before adding a suffix.
  await custom.pressSequentially('jev-latest-extended');
  await expect(custom).toHaveValue('jev-latest-extended');
  await expect(evaluate).toContainText('Model: jev-latest-extended');
  await page.keyboard.press('Escape');
  await evaluate.locator('button.edit-button').dispatchEvent('click');
  await expect(custom).toHaveValue('jev-latest-extended');
  await custom.fill('jev-latest');
  await expect(custom).toBeVisible();
  await custom.pressSequentially('-again');
  await expect(custom).toHaveValue('jev-latest-again');
  await selectDecisionModel(editor, 'jev-latest');
  await expect(custom).toHaveCount(0);
});

test('Decision AI failure ports follow Catch all exceptions independently of the HTTP status toggle', async ({
  page,
}) => {
  const editor = await openFixture(page);
  const evaluate = editor.locator('.node[data-nodeid="evaluate"]');
  await evaluate.locator('button.edit-button').dispatchEvent('click');
  await editor.getByText('Error behavior', { exact: true }).click();
  const catchFailures = editor.locator('input#catchRequestFailed');
  const failHttp = editor.locator('input#errorOnNon200');
  const failurePorts = evaluate.locator('.port-label', { hasText: /^(Run failed|Run error)$/ });
  await expect(failurePorts).toHaveCount(0);
  await failHttp.locator('..').click();
  await expect(failHttp).not.toBeChecked();
  await expect(failurePorts).toHaveCount(0);
  await catchFailures.locator('..').click();
  await expect(catchFailures).toBeChecked();
  await expect(failurePorts).toHaveCount(2);
  await failHttp.locator('..').click();
  await expect(failHttp).toBeChecked();
  await expect(failurePorts).toHaveCount(2);
  await catchFailures.locator('..').click();
  await expect(catchFailures).not.toBeChecked();
  await expect(failurePorts).toHaveCount(0);
  await failHttp.locator('..').click();
  await expect(failHttp).not.toBeChecked();
  await expect(failurePorts).toHaveCount(0);
});

test('Image file selection infers Media Type from the selected filename, including JPEG extensions', async ({
  page,
}) => {
  // Exercise the ordinary browser file-input fallback rather than the OS picker.
  await page.addInitScript(() => {
    delete (window as any).showOpenFilePicker;
  });
  const editor = await openFixture(page);
  const image = editor.locator('.node[data-nodeid="image"]');
  await image.locator('button.edit-button').dispatchEvent('click');
  const imageBytes = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    return {
      jpeg: canvas.toDataURL('image/jpeg').split(',')[1]!,
      png: canvas.toDataURL('image/png').split(',')[1]!,
    };
  });

  for (const file of [
    { name: 'photo.JPG', mimeType: 'image/jpeg', encoded: imageBytes.jpeg, label: 'JPEG' },
    { name: 'photo.jpeg', mimeType: 'image/jpeg', encoded: imageBytes.jpeg, label: 'JPEG' },
    { name: 'photo.png', mimeType: 'image/png', encoded: imageBytes.png, label: 'PNG' },
    {
      name: 'photo.gif',
      mimeType: 'image/gif',
      encoded: 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
      label: 'GIF',
    },
  ]) {
    const chooser = page.waitForEvent('filechooser');
    await editor.getByRole('button', { name: 'Pick Image', exact: true }).click();
    await (
      await chooser
    ).setFiles({ name: file.name, mimeType: file.mimeType, buffer: Buffer.from(file.encoded, 'base64') });
    await expect(image).toContainText(`Media Type: ${file.label}`);
    await expect(editor.getByText('Image selected', { exact: true })).toBeVisible();
  }
});
