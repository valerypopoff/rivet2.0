import fs from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import type { UiGraph } from '../../core/src/model/UiGraph';
import { getUiGraphChatMessagesStateKey } from '../../core/src/model/UiGraph';
import {
  decodeRivetWebAppStorageBinaryFrame,
  encodeRivetWebAppStorageBinaryFrame,
  serializeRivetWebAppStoredValuePatch,
} from '../../core/src/model/WebAppBrowserStorageRpc';
import {
  getUiGraphChatStorageKey,
  getUiGraphResponseTraceStorageKey,
} from '../../core/src/model/UiGraphBrowserRuntime';
import { RIVET_MARKDOWN_SANITIZER_POLICY } from '../../core/src/model/MarkdownSanitizationPolicy';
import { RIVET_WEB_APP_DOCUMENT_CSS, RIVET_WEB_APP_RENDERER_CSS } from '../../core/src/model/UiGraphRendererStyles';
import { RIVET_WEB_APP_CLIENT_JS } from '../../node/src/generated/webAppClient.generated';

const requireFromStudioServerWeb = createRequire(import.meta.url);

test('DOMPurify neutralizes reparsed templates, shadow templates and hook-detached handlers', async ({ page }) => {
  await page.route('http://example.test/sanitizer-security', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }),
  );
  await page.goto('http://example.test/sanitizer-security');
  await page.addScriptTag({ content: readRivetWebAppBrowserAsset('dompurify/dist/purify.min.js') });
  const result = await page.evaluate(() => {
    const purify = (window as unknown as { DOMPurify: typeof import('dompurify').default }).DOMPurify;
    const reparsed = document.createElement('div');
    reparsed.innerHTML = purify.sanitize('<form><div>{</form><form>{fixture}</form>}', { SAFE_FOR_TEMPLATES: true });
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.append('$', document.createElement('object'), '{fixture}');
    purify.sanitize(host, { IN_PLACE: true, SAFE_FOR_TEMPLATES: true });
    const handlers: (string | null)[] = [];
    for (const mode of ['parent', 'sibling']) {
      const root = document.createElement('div');
      root.innerHTML = '<figure><img class="drop"><img id="evil" onerror="fixture()"></figure><p>kept</p>';
      const evil = root.querySelector('#evil')!;
      purify.addHook('afterSanitizeAttributes', (node) => {
        if (node.getAttribute?.('class') !== 'drop') return;
        if (mode === 'parent') node.parentElement!.remove();
        else node.nextElementSibling!.remove();
      });
      try {
        purify.sanitize(root, { IN_PLACE: true });
        handlers.push(evil.getAttribute('onerror'));
      } finally {
        purify.removeAllHooks();
      }
    }
    return {
      reparsed: reparsed.textContent,
      shadow: shadow.textContent,
      handlers,
      ordinary: purify.sanitize('<strong>kept</strong><img onerror="fixture()">'),
    };
  });
  expect(result.reparsed).not.toContain('{{');
  expect(result.shadow).not.toContain('${');
  expect(result.handlers).toEqual([null, null]);
  expect(result.ordinary).toContain('<strong>kept</strong>');
  expect(result.ordinary).not.toContain('onerror');
});

function readRivetWebAppBrowserAsset(packagePath: string): string {
  return fs.readFileSync(requireFromStudioServerWeb.resolve(packagePath), 'utf8');
}

const appStyles = `<style>${RIVET_WEB_APP_DOCUMENT_CSS}${RIVET_WEB_APP_RENDERER_CSS}</style>`;

function createWebAppHtml(
  clientScript: string,
  extraBodyHtml = '',
  configOverrides: Record<string, unknown> = {},
): string {
  const markedScript = readRivetWebAppBrowserAsset('marked/marked.min.js');
  const domPurifyScript = readRivetWebAppBrowserAsset('dompurify/dist/purify.min.js');
  const config = {
    actionPath: 'http://example.test/actions/run',
    initialState: { prompt: 'initial value' },
    markdownSanitizerPolicy: RIVET_MARKDOWN_SANITIZER_POLICY,
    revisionKey: 'old-revision',
    uiGraph: {
      components: [
        { type: 'markdown', markdown: '**Rendered markdown**' },
        { type: 'input', label: 'Prompt', stateKey: 'prompt' },
        {
          id: 'run-button',
          type: 'button',
          label: 'Run',
          action: {
            graphId: 'run-graph',
            inputMappings: [{ inputKey: 'prompt', stateKey: 'prompt' }],
          },
        },
      ],
    },
    ...configOverrides,
  };

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Stale web app test</title>
</head>
<body>
  <div id="app" class="rivet-web-app-root"></div>
  <script>
    window.__RIVET_WEB_APP__ = ${JSON.stringify(config)};
  </script>
  <script>${markedScript.replace(/<\/script/gi, '<\\/script')}</script>
  <script>${domPurifyScript.replace(/<\/script/gi, '<\\/script')}</script>
  <script>${clientScript.replace(/<\/script/gi, '<\\/script')}</script>
  ${extraBodyHtml}
</body>
</html>`;
}

const CHAT_COMPONENT_ID = 'playwright-chat';
const CHAT_UI_GRAPH = {
  components: [{ action: { type: 'runGraph' }, id: CHAT_COMPONENT_ID, title: 'Persisted chat', type: 'chat' }],
  id: 'playwright-indexeddb-chat',
} as unknown as UiGraph;

function createChatWebAppHtml(clientScript: string): string {
  const markedScript = readRivetWebAppBrowserAsset('marked/marked.min.js');
  const domPurifyScript = readRivetWebAppBrowserAsset('dompurify/dist/purify.min.js');
  const config = {
    actionPath: 'http://example.test/actions/chat',
    initialState: {},
    markdownSanitizerPolicy: RIVET_MARKDOWN_SANITIZER_POLICY,
    revisionKey: 'indexeddb-revision',
    uiGraph: CHAT_UI_GRAPH,
  };

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>IndexedDB chat storage test</title>
</head>
<body>
  <div id="app" class="rivet-web-app-root"></div>
  <script>
    window.__RIVET_WEB_APP__ = ${JSON.stringify(config)};
  </script>
  <script>${markedScript.replace(/<\/script/gi, '<\\/script')}</script>
  <script>${domPurifyScript.replace(/<\/script/gi, '<\\/script')}</script>
  <script>${clientScript.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>`;
}

function getLegacyChatState(): Record<string, unknown> {
  return {
    [`__rivet_chat_${CHAT_COMPONENT_ID}_draft`]: 'Migrated draft',
    [`__rivet_chat_${CHAT_COMPONENT_ID}_messages`]: [
      { content: 'Migrated question', role: 'user', timestamp: '2026-08-31T12:00:00.000Z' },
      { content: 'Migrated answer', role: 'assistant', timestamp: '2026-08-31T12:00:01.000Z' },
    ],
    [`__rivet_chat_${CHAT_COMPONENT_ID}_pins`]: [1],
  };
}

async function mockChatReplies(context: BrowserContext) {
  const messagesKey = getUiGraphChatMessagesStateKey(CHAT_UI_GRAPH.components[0]!.id);
  const snapshots: unknown[] = [];
  await context.route('http://example.test/actions/chat', (route) => {
    const { state, storage } = route.request().postDataJSON();
    snapshots.push(storage);
    const messages = state[messagesKey];
    const question = messages.at(-1).content;
    return route.fulfill({
      json: {
        statePatch: { [messagesKey]: [...messages, { role: 'assistant', content: `Reply to ${question}` }] },
        storagePatch: { question },
      },
    });
  });
  return snapshots;
}

test('Rivet web app client turns revision mismatches into a reload modal', async ({ page }) => {
  let htmlRequestCount = 0;
  let actionRequestBody: unknown;

  await page.route('http://example.test/app', async (route) => {
    htmlRequestCount += 1;
    await route.fulfill({
      body: createWebAppHtml(RIVET_WEB_APP_CLIENT_JS),
      contentType: 'text/html',
      status: 200,
    });
  });

  await page.route('http://example.test/actions/run', async (route) => {
    actionRequestBody = route.request().postDataJSON();
    await route.fulfill({
      body: JSON.stringify({
        error: 'Rivet web app revision mismatch.',
        code: 'revision_mismatch',
      }),
      contentType: 'application/json',
      status: 409,
    });
  });

  await page.goto('http://example.test/app');
  await page.getByLabel('Prompt').fill('preserved value');
  await page.getByRole('button', { name: 'Run' }).click();

  const modal = page.getByRole('dialog', { name: 'This app was updated. Reload to continue.' });
  await expect(modal).toBeVisible();
  await expect(modal.getByRole('button', { name: 'Reload' })).toBeVisible();
  await expect(page.getByLabel('Prompt')).toHaveValue('preserved value');
  expect(actionRequestBody).toMatchObject({
    componentId: 'run-button',
    revisionKey: 'old-revision',
    state: {
      prompt: 'preserved value',
    },
  });

  await modal.getByRole('button', { name: 'Reload' }).click();
  await expect.poll(() => htmlRequestCount).toBe(2);
});

test('Rivet web app inspector groups profile attempts and retains classifier diagnostics', async ({
  page,
}, testInfo) => {
  const uiGraph = {
    id: 'classifier-inspection',
    components: [{ id: 'chat', type: 'chat', action: { type: 'runGraph' }, allowResponseInspection: true }],
  } as unknown as UiGraph;
  const location = { origin: 'http://example.test', pathname: '/classifier-inspection' };
  const base = {
    family: 'classifier',
    nodeId: 'evaluate',
    processId: 'process',
    roundIndex: 0,
    provider: 'perplexity',
    model: 'decider',
  };
  const trace = {
    schemaVersion: 1,
    traceId: 'classifier-trace',
    scope: 'response',
    rootRunId: 'classifier-trace',
    graphRunId: 'run',
    graphId: 'graph',
    status: 'error',
    summary: {
      modelCallCount: 1,
      toolCallCount: 1,
      retryCount: 0,
      fallbackCount: 1,
      knownCostUsd: 0,
      costStatus: 'unknown',
    },
    modelCalls: [
      {
        callId: 'baseten-call',
        nodeId: 'chat',
        processId: 'llm-process',
        provider: 'custom',
        customProviderApi: 'completions',
        model: 'deepseek-ai/DeepSeek-V4-Flash-0731',
        profileName: 'LLM profile - baseten',
        profileIndex: 0,
        roundIndex: 0,
        attemptIndex: 0,
        outcome: 'success',
        durationMs: 19_600,
        usage: { promptTokens: 9200, completionTokens: 2378, cachedTokens: 0, reasoningTokens: 0 },
        pricing: { status: 'unknown' },
        finishReason: 'stop',
      },
    ],
    toolCalls: [
      {
        toolCallId: 'fixture-tool',
        toolName: 'Lookup',
        sourceNodeId: 'chat',
        sourceProcessId: 'llm-process',
        handlerKind: 'graph',
        outcome: 'success',
        durationMs: 25,
      },
    ],
    omittedModelCallCount: 0,
    omittedToolCallCount: 0,
    omittedProfileAttemptCount: 3,
    profileAttempts: [
      ...[
        { stage: 'health-gate', outcome: 'success', healthState: 'closed', profileHealthKey: 'llm-profile-health' },
        { stage: 'request', outcome: 'success', attemptIndex: 0, status: 200 },
        {
          stage: 'health-update',
          outcome: 'success',
          healthState: 'closed',
          healthOutcome: 'healthy',
          profileHealthKey: 'llm-profile-health',
        },
      ].map((attempt, index) => ({
        ...attempt,
        eventId: `llm-attempt-${index}`,
        nodeId: 'chat',
        processId: 'llm-process',
        provider: 'custom',
        customProviderApi: 'completions',
        model: 'deepseek-ai/DeepSeek-V4-Flash-0731',
        profileIndex: 0,
        profileName: 'LLM profile - baseten',
        roundIndex: 0,
      })),
      {
        ...base,
        eventId: 'gate',
        profileIndex: 0,
        profileName: 'Suspended classifier',
        stage: 'health-gate',
        outcome: 'skipped',
        healthState: 'open',
        healthDisposition: 'deny',
      },
      {
        ...base,
        eventId: 'failed',
        profileIndex: 1,
        profileName: 'Backup classifier',
        stage: 'request',
        outcome: 'failure',
        failureKind: 'authentication',
        attemptIndex: 0,
        status: 401,
        durationMs: 250,
        error: 'Authentication failed.',
      },
      {
        ...base,
        eventId: 'retry',
        profileIndex: 1,
        profileName: 'Backup classifier',
        stage: 'request',
        outcome: 'success',
        attemptIndex: 1,
        status: 200,
        durationMs: 100,
        classifierUsage: { inputTokens: 1000, outputTokens: 8, estimatedCostUsd: 0.00004 },
      },
    ],
  };
  await page.addInitScript(
    ({ chatKey, messagesKey, traceKey, trace }) => {
      localStorage.setItem(
        chatKey,
        JSON.stringify({
          [messagesKey]: [{ role: 'assistant', content: 'Failed classifier response', responseTraceId: trace.traceId }],
        }),
      );
      localStorage.setItem(traceKey, JSON.stringify([trace]));
    },
    {
      chatKey: getUiGraphChatStorageKey(uiGraph, location)!,
      messagesKey: getUiGraphChatMessagesStateKey('chat' as never),
      traceKey: getUiGraphResponseTraceStorageKey(uiGraph, 'chat' as never, location)!,
      trace,
    },
  );
  await page.route('http://example.test/classifier-inspection', (route) =>
    route.fulfill({
      body: createWebAppHtml(RIVET_WEB_APP_CLIENT_JS, appStyles, { uiGraph, initialState: {} }),
      contentType: 'text/html',
    }),
  );
  await page.goto('http://example.test/classifier-inspection');
  await page.locator('.rivet-web-app-chat-message').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Inspect response', exact: true }).click();
  const inspector = page.getByRole('dialog', { name: 'Response inspector' });
  await expect(inspector).toContainText('Decision AI requests2 (retained evidence only)');
  await expect(inspector).toContainText('3 additional profile-attempt rows (requests or decisions) omitted');
  await expect(inspector).toContainText('Profile fallbacks1');
  const modelCalls = inspector
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: /^Model calls \(1\)$/ }) });
  const modelCall = modelCalls.locator('article');
  await expect(modelCall).toHaveCount(1);
  await expect(modelCall.locator(':scope > *')).toHaveText([
    'Profile: LLM profile - baseten',
    'Custom Completions, model deepseek-ai/DeepSeek-V4-Flash-0731',
    'round 1, attempt 1: success',
    '19.6 sec · 9,200 in, 2,378 out, 0 cached, 0 reasoning · cost unknown',
    'Finish reason: stop',
  ]);
  await expect(modelCall.locator('code')).toHaveText(['LLM profile - baseten', 'deepseek-ai/DeepSeek-V4-Flash-0731']);
  await expect(modelCall.locator('.rivet-agent-response-inspector-outcome-success')).toHaveText('success');
  await expect(inspector.getByText('Tool calls (1)', { exact: true })).toBeVisible();
  await modelCalls.screenshot({ path: testInfo.outputPath('response-inspector-model-call.png') });
  const requests = inspector
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: /^Decision AI requests$/ }) });
  const decisions = inspector
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: /^Profile attempts \(4\)$/ }) });
  await expect(requests.locator('article')).toHaveCount(1);
  await expect(requests.locator('code')).toHaveText(['Backup classifier', 'decider']);
  await expect(requests.locator('strong')).toHaveText(['request', 'request']);
  await expect(requests).toContainText(
    'request: attempt 1, failure, authentication, HTTP 401, 0.25 sec, usage not reported, cost unknown',
  );
  await expect(requests).toContainText('request: attempt 2, success, HTTP 200, 0.10 sec');
  await expect(requests).toContainText('Authentication failed.');
  await expect(requests.locator('.rivet-agent-response-inspector-outcome-failure')).toHaveText('failure');
  await expect(requests.locator('.rivet-agent-response-inspector-outcome-success')).toHaveText('success');
  const outcomeColors = await requests.evaluate((section) => {
    const context = document.createElement('canvas').getContext('2d')!;
    const rgb = (color: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3);
    };
    return {
      failure: rgb(getComputedStyle(section.querySelector('.rivet-agent-response-inspector-outcome-failure')!).color),
      success: rgb(getComputedStyle(section.querySelector('.rivet-agent-response-inspector-outcome-success')!).color),
      background: rgb(getComputedStyle(section.closest('[role="dialog"]')!).backgroundColor),
    };
  });
  const luminance = (color: number[]) =>
    color
      .map((channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      })
      .reduce((total, channel, index) => total + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
  const foregroundLuminance = luminance(outcomeColors.failure);
  const backgroundLuminance = luminance(outcomeColors.background);
  expect(outcomeColors.failure[0]!).toBeGreaterThan(outcomeColors.failure[1]!);
  expect(outcomeColors.success[1]!).toBeGreaterThan(outcomeColors.success[0]!);
  expect((foregroundLuminance + 0.05) / (backgroundLuminance + 0.05)).toBeGreaterThanOrEqual(4.5);
  await expect(requests).not.toContainText('round');
  await expect(decisions).toContainText('Profile Suspended classifier');
  await expect(decisions).toContainText('profile suspended, skipped');
  await expect(decisions).not.toContainText('Backup classifier');
  await expect(decisions).not.toContainText('omitted');
  await expect(requests).not.toContainText('omitted');
  const profile = decisions.locator('article').filter({ hasText: 'LLM profile - baseten' });
  await expect(profile).toHaveCount(1);
  await expect(profile.locator('code')).toHaveText(['LLM profile - baseten', 'deepseek-ai/DeepSeek-V4-Flash-0731']);
  await expect(profile.getByText('Round 1', { exact: true })).toHaveCount(1);
  await expect(profile.locator('strong')).toHaveText(['reliability check', 'request', 'reliability update']);
  await expect(profile).toContainText('reliability check: success, profile available');
  await expect(profile).toContainText('request: attempt 1, success, HTTP 200');
  await expect(profile).toContainText('reliability update: recorded success, profile available');
  await expect(profile.locator('.rivet-agent-response-inspector-outcome-success')).toHaveCount(3);
  await expect(decisions.locator('.rivet-agent-response-inspector-outcome-failure')).toHaveText(
    'profile suspended, skipped',
  );
  await expect(profile.locator('code').first()).toHaveCSS('font-family', 'monospace');
  expect(
    await profile
      .locator('strong')
      .first()
      .evaluate((element) => Number(getComputedStyle(element).fontWeight)),
  ).toBeGreaterThanOrEqual(600);
  await decisions.screenshot({ path: testInfo.outputPath('response-inspector-profile-attempts.png') });
  await inspector.getByRole('button', { name: 'Close response inspector' }).click();
  await expect(inspector).not.toBeVisible();
});

test('Rivet web app keeps sign-out available and stops retries after WebSocket revocation', async ({ page }) => {
  let actionStarts = 0;
  let httpActionRequests = 0;
  let webSocketConnections = 0;
  const logout = '<a class="rivet-web-app-auth-logout" href="/apps/auth/logout">Sign out</a>';

  await page.clock.install();
  await page.route('http://example.test/revoked-websocket-app', async (route) => {
    await route.fulfill({
      body: createWebAppHtml(RIVET_WEB_APP_CLIENT_JS, logout, {
        actionTransport: { socketPath: 'http://example.test/actions/ws', type: 'websocket' },
      }),
      contentType: 'text/html',
      status: 200,
    });
  });
  await page.route('http://example.test/actions/run', async (route) => {
    httpActionRequests += 1;
    await route.fulfill({ status: 500 });
  });
  await page.routeWebSocket('ws://example.test/actions/ws', (webSocket) => {
    webSocketConnections += 1;
    webSocket.onMessage((raw) => {
      const message = JSON.parse(String(raw)) as { type?: string };
      if (message.type === 'client.hello') {
        webSocket.send(JSON.stringify({ capabilities: [], protocolVersion: 1, type: 'server.ready' }));
      } else if (message.type === 'action.start') {
        actionStarts += 1;
        webSocket.close({ code: 1008, reason: 'Web app access was revoked' });
      }
    });
  });

  await page.goto('http://example.test/revoked-websocket-app');
  await page.getByRole('button', { name: 'Run' }).click();
  await expect(page.locator('.rivet-web-app-error')).toContainText('Web app access was revoked');
  // Advance beyond the maximum reconnect delay without sleeping in the browser.
  await page.clock.runFor(12_000);
  await expect(page.getByRole('link', { name: 'Sign out' })).toBeVisible();
  await expect(page.locator('.rivet-web-app-markdown strong')).toHaveText('Rendered markdown');

  expect(actionStarts).toBe(1);
  expect(httpActionRequests).toBe(0);
  expect(webSocketConnections).toBe(1);
});

test('Rivet web app migrates legacy Chat state to IndexedDB and synchronizes it across tabs', async ({
  context,
  page,
}) => {
  const appUrl = 'http://example.test/indexeddb-chat';
  const legacyKey = getUiGraphChatStorageKey(CHAT_UI_GRAPH, {
    origin: 'http://example.test',
    pathname: '/indexeddb-chat',
  });
  expect(legacyKey).toBeTruthy();

  await context.addInitScript(
    ({ key, seedMarker, value }) => {
      if (localStorage.getItem(seedMarker) === 'complete') return;
      localStorage.setItem(key, value);
      localStorage.setItem(seedMarker, 'complete');
    },
    {
      key: legacyKey!,
      seedMarker: 'rivet-playwright-indexeddb-migration-seeded',
      value: JSON.stringify(getLegacyChatState()),
    },
  );
  await context.route(`${appUrl}**`, async (route) => {
    await route.fulfill({ body: createChatWebAppHtml(RIVET_WEB_APP_CLIENT_JS), contentType: 'text/html', status: 200 });
  });

  const firstComposer = page.getByLabel('Message', { exact: true });
  await page.goto(`${appUrl}?storageScope=first-story`);
  await expect(firstComposer).toHaveValue('');
  await expect(firstComposer).toBeFocused();
  await expect(page.locator('.rivet-web-app-chat-message')).toHaveCount(0);

  await page.goto(appUrl);
  await expect(firstComposer).toHaveValue('Migrated draft');
  await expect(page.getByText('Migrated question', { exact: true })).toBeVisible();
  await expect(page.getByText('Migrated answer', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show 1 pinned response' }).click();
  await expect(page.locator('.rivet-web-app-chat-pin')).toHaveCount(1);
  expect(await page.evaluate((key) => localStorage.getItem(key), legacyKey!)).toBe(
    JSON.stringify(getLegacyChatState()),
  );

  await page.evaluate((key) => localStorage.removeItem(key), legacyKey!);

  const secondPage = await context.newPage();
  await secondPage.goto(`${appUrl}?view=other&storageScope=`);
  const secondComposer = secondPage.getByLabel('Message', { exact: true });
  await expect(secondComposer).toHaveValue('Migrated draft');
  await secondComposer.blur();

  await page.reload();
  await expect(firstComposer).toBeFocused();
  await page.keyboard.type('!');
  await expect(secondComposer).toHaveValue('Migrated draft!');
  await expect(page.getByText('Migrated answer', { exact: true })).toBeVisible();
  await expect(page.locator('.rivet-web-app-chat-title')).toHaveText('New chat');
  const pinnedResponsesButton = page.getByRole('button', { name: 'Show 1 pinned response' });
  await expect(pinnedResponsesButton).toBeVisible();

  await page.getByRole('button', { name: 'New chat' }).click();
  await expect(page.locator('.rivet-web-app-chat-message')).toHaveCount(0);
  await expect(pinnedResponsesButton).toHaveCount(0);
  await expect(firstComposer).toHaveValue('Migrated draft!');
  await expect(secondPage.locator('.rivet-web-app-chat-message')).toHaveCount(0);
  await expect(secondComposer).toHaveValue('Migrated draft!');
  await expect(secondComposer).not.toBeFocused();

  await secondPage.close();
});

test('embedded Chat restores each story by iframe storageScope, including its Stored Values', async ({ page }) => {
  const host = 'http://constructor.example.test/story';
  const app = 'http://example.test/apps/chat';
  const html = createChatWebAppHtml(RIVET_WEB_APP_CLIENT_JS);
  await page.route(`${host}/*`, (route) => {
    const story = route.request().url().split('/').pop();
    const src = `${app}?storageScope=${story}`;
    return route.fulfill({
      contentType: 'text/html',
      body: `<iframe id="chat" src="${src}"></iframe><iframe id="mirror" src="${src}&amp;view=other"></iframe>`,
    });
  });
  await page.route(`${app}**`, (route) => route.fulfill({ contentType: 'text/html', body: html }));
  const snapshots = await mockChatReplies(page.context());

  const chat = page.frameLocator('#chat');
  const mirror = page.frameLocator('#mirror');
  const ask = async (question: string) => {
    await expect(mirror.getByLabel('Message', { exact: true })).toBeVisible();
    await chat.getByLabel('Message', { exact: true }).fill(question);
    await chat.getByRole('button', { name: 'Send message' }).click();
    // The second frame sees a reply only once the first frame has committed it.
    await expect(mirror.getByText(`Reply to ${question}`, { exact: true })).toBeVisible();
  };
  await page.goto(`${host}/one`);
  await ask('First');
  await page.goto(`${host}/two`);
  await expect(chat.getByLabel('Message', { exact: true })).toBeVisible();
  await expect(chat.locator('.rivet-web-app-chat-message')).toHaveCount(0);
  await ask('Second');
  await page.goto(`${host}/one`);
  await expect(chat.getByText('Reply to First', { exact: true })).toBeVisible();
  await expect(chat.getByText('Reply to Second', { exact: true })).toHaveCount(0);
  await ask('Follow up');
  expect(snapshots).toEqual([{}, {}, { question: 'First' }]);
});

test('an unreadable chat opens in memory without replacing saved history or blocking Stored Values', async ({
  context,
  page,
}) => {
  const app = new URL('http://example.test/apps/chat?storageScope=story');
  const html = createChatWebAppHtml(RIVET_WEB_APP_CLIENT_JS);
  await context.route(app.href, (route) => route.fulfill({ contentType: 'text/html', body: html }));
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: getUiGraphChatStorageKey(CHAT_UI_GRAPH, app)!,
    value: JSON.stringify(getLegacyChatState()),
  });
  await page.goto(app.href);
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue('Migrated draft');

  const affected = await context.newPage();
  await affected.addInitScript(() => {
    // Simulate missing chunks for just this tab, leaving the real saved record available for verification.
    const getAll = IDBIndex.prototype.getAll;
    IDBIndex.prototype.getAll = function (range, count) {
      const chat = range instanceof IDBKeyRange && String(range.lower[0]).includes('\u0000chat-state\u0000');
      return getAll.call(this, chat ? 'missing' : range, count);
    };
  });
  const snapshots = await mockChatReplies(context);
  await affected.goto(app.href);
  await expect(affected.getByRole('alert')).toContainText('Saved chat could not be read');
  await affected.getByLabel('Message', { exact: true }).fill('Temporary question');
  await affected.getByRole('button', { name: 'Send message' }).click();
  await expect(affected.getByText('Reply to Temporary question', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue('Migrated draft');
  await expect(page.getByText('Migrated answer', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByText('Reply to Migrated draft', { exact: true })).toBeVisible();
  expect(snapshots).toEqual([{}, { question: 'Temporary question' }]);
});

test('overlapping storage RPC commits keep the newer value and merge independent keys', async ({ page }) => {
  const url = 'http://example.test/ordered';
  const socketPath = 'ws://example.test/ordered/ws';
  const uiGraph = {
    id: 'ordered',
    components: ['First', 'Second'].map((label) => ({
      id: label,
      type: 'button',
      label,
      action: { type: 'runGraph', graphId: 'main' },
    })),
  };
  const body = createWebAppHtml(RIVET_WEB_APP_CLIENT_JS, '', {
    uiGraph,
    actionTransport: { type: 'websocket', socketPath },
  });
  await page.route(url, (route) => route.fulfill({ contentType: 'text/html', body }));
  const starts: string[] = [];
  const acknowledgements: string[] = [];
  const stored: unknown[] = [];
  await page.routeWebSocket(socketPath, (socket) => {
    const readSessionId = crypto.randomUUID();
    let readTransferId: string | undefined;
    const complete = (id: string) =>
      socket.send(JSON.stringify({ type: 'action.completed', requestId: id, runId: id, sequence: 2, statePatch: {} }));
    const read = (key: string) => {
      const requestId = starts[2];
      socket.send(
        JSON.stringify({
          type: 'storage.get',
          requestId,
          runId: requestId,
          storageSessionId: readSessionId,
          storageRequestId: key,
          key,
        }),
      );
    };
    socket.onMessage((raw) => {
      if (typeof raw !== 'string') {
        const frame = decodeRivetWebAppStorageBinaryFrame(raw);
        expect(frame?.storageSessionId).toBe(readSessionId);
        expect(frame?.transferId).toBe(readTransferId);
        stored.push(JSON.parse(new TextDecoder().decode(frame!.bytes)));
        if (stored.length === 1) read('separate');
        else complete(starts[2]!);
        return;
      }
      const message = JSON.parse(String(raw));
      if (message.type === 'client.hello') {
        socket.send(
          JSON.stringify({ type: 'server.ready', protocolVersion: 1, capabilities: ['browser-storage-rpc-v2'] }),
        );
      } else if (message.type === 'action.start') {
        const { requestId } = message;
        starts.push(requestId);
        socket.send(JSON.stringify({ type: 'action.accepted', requestId, runId: requestId, sequence: 1 }));
        if (starts.length === 3) return read('shared');
        if (starts.length !== 2) return;
        for (const id of [...starts].reverse()) {
          const patch: Record<string, string | boolean> =
            id === starts[0] ? { shared: 'old', separate: true } : { shared: 'new' };
          const bytes = serializeRivetWebAppStoredValuePatch(patch);
          const storageSessionId = crypto.randomUUID();
          const transferId = crypto.randomUUID();
          socket.send(
            JSON.stringify({
              type: 'storage.commit.start',
              storageSessionId,
              transferId,
              runId: id,
              requestId: id,
              byteLength: bytes.length,
              chunkCount: 1,
            }),
          );
          socket.send(Buffer.from(encodeRivetWebAppStorageBinaryFrame(storageSessionId, transferId, 0, bytes)));
        }
      } else if (message.type === 'storage.transfer.start') {
        readTransferId = message.transferId;
      } else if (message.type === 'storage.error') {
        stored.push(message.code);
      } else if (message.type === 'storage.commit.ack') {
        acknowledgements.push(message.requestId);
        complete(message.requestId);
      }
    });
  });
  await page.goto(url);
  await page.getByRole('button', { name: 'First' }).click();
  await expect.poll(() => starts.length).toBe(1);
  await page.getByRole('button', { name: 'Second' }).click();
  await expect.poll(() => acknowledgements.length).toBe(2);
  // Read through RPC on a non-localhost HTTP origin, where crypto.randomUUID is unavailable.
  await page.reload();
  await page.getByRole('button', { name: 'First' }).click();
  await expect.poll(() => stored).toEqual(['new', true]);
});

test('callParent uses one reply port per request in a cross-origin iframe', async ({ page }) => {
  await page.route('http://reader.test/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<iframe src="http://example.test/assistant"></iframe>
      <script>
        const calls = [];
        window.addEventListener('message', event => {
          if (event.origin !== 'http://example.test' || event.source !== document.querySelector('iframe').contentWindow) return;
          if (event.data.method !== 'getData') return;
          if (event.data.params.chapter === 3) {
            const shared = { text: 'x'.repeat(1024) };
            event.ports[0].postMessage(Array(512).fill(shared));
            return;
          }
          calls.push(event);
          if (calls.length === 2) {
            for (const call of calls.reverse()) {
              call.ports[0].postMessage({ text: 'chapter ' + call.data.params.chapter });
              call.ports[0].postMessage('duplicate');
            }
          }
        });
      </script>`,
    }),
  );
  await page.route('http://example.test/assistant', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: createWebAppHtml(RIVET_WEB_APP_CLIENT_JS, '', {
        actionTransport: { socketPath: 'http://example.test/actions/ws', type: 'websocket' },
      }),
    }),
  );
  const replies: unknown[] = [];
  await page.routeWebSocket('ws://example.test/actions/ws', (socket) => {
    socket.onMessage((raw) => {
      const message = JSON.parse(String(raw));
      if (message.type === 'client.hello')
        socket.send(JSON.stringify({ type: 'server.ready', protocolVersion: 1, capabilities: ['parent-call-v1'] }));
      if (message.type === 'action.start' && message.parentCalls) {
        socket.send(
          JSON.stringify({ type: 'action.accepted', requestId: message.requestId, runId: 'run', sequence: 1 }),
        );
        for (const chapter of [1, 2, 3]) {
          socket.send(
            JSON.stringify({
              type: 'parent.request',
              runId: 'run',
              callId: String(chapter),
              method: 'getData',
              params: { chapter },
            }),
          );
        }
      }
      if (message.type === 'parent.response') replies.push(message);
    });
  });
  await page.goto('http://reader.test/');
  await page.frameLocator('iframe').getByRole('button', { name: 'Run' }).click();
  await expect.poll(() => replies.length).toBe(3);
  expect(replies).toContainEqual({ type: 'parent.response', ok: false, runId: 'run', callId: '3' });
  expect(replies).toEqual(
    expect.arrayContaining(
      [1, 2].map((chapter) => ({
        type: 'parent.response',
        ok: true,
        runId: 'run',
        callId: String(chapter),
        result: { text: 'chapter ' + chapter },
      })),
    ),
  );
});

test('live callParent workflow uses each reply across sites and ports', async ({ page, baseURL }) => {
  const port = process.env.PLAYWRIGHT_CALL_PARENT_PORT;
  test.skip(!port, 'Requires the local examples/call-parent website and published demo app');
  expect(port, 'PLAYWRIGHT_CALL_PARENT_PORT must be a port number').toMatch(/^[1-9]\d{0,4}$/);
  expect(Number(port)).toBeLessThanOrEqual(65535);
  const rivet = new URL(baseURL!);
  expect(rivet.protocol).toBe('http:');
  expect(['127.0.0.1', 'localhost']).toContain(rivet.hostname);
  const cases = [
    [rivet.hostname, rivet.hostname, 'same-site'],
    ['reader.localhost', 'rivet.localhost', 'cross-site'],
    // Chromium omits Fetch Metadata on ordinary HTTP test domains.
    ['reader.test', 'rivet.example', null],
  ] as const;
  for (const [parentHost, appHost, site] of cases) {
    await test.step(`${parentHost} embeds ${appHost}`, async () => {
      const parent = new URL(`http://${parentHost}:${port}/`);
      parent.searchParams.set('rivetPort', rivet.port || '80');
      const app = new URL('/apps/call-parent-demo', rivet.origin);
      app.hostname = appHost;
      expect(parent.origin).not.toBe(app.origin);

      const [request] = await Promise.all([page.waitForRequest(app.href, { timeout: 10_000 }), page.goto(parent.href)]);
      expect(request.isNavigationRequest()).toBe(true);
      expect(request.frame().url()).toBe(app.href);
      if (site) expect(await request.headerValue('sec-fetch-site')).toBe(site);
      await checkParentReplies(page);
    });
  }
});

async function checkParentReplies(page: Page) {
  const app = page.frameLocator('#assistant');
  const receipts = new Set<string>();
  for (const turn of [1, 2]) {
    const question = `Reader asks "Where is the map?" · ${turn}`;
    const text = `Chapter 5 — ${crypto.randomUUID()}`;
    await page.getByLabel('Reply to the next request').fill(text);
    await app.getByRole('textbox').fill(question);
    await app.getByRole('button', { name: 'Ask parent' }).click();

    await expect(page.locator('#reply')).toContainText(text);
    expect(JSON.parse(await page.locator('#request').innerText())).toEqual({
      method: 'getData',
      params: { chapter: 5, question },
    });
    const reply = JSON.parse(await page.locator('#reply').innerText());
    expect(reply).toEqual({ text, receipt: expect.any(String) });
    receipts.add(reply.receipt);
    await expect(app.getByText(`${text} Receipt ${reply.receipt}`, { exact: true })).toBeVisible();
  }
  expect(receipts.size).toBe(2);
}

test('Rivet web app warns when IndexedDB is unavailable', async ({ browser }) => {
  const context = await browser.newContext();
  try {
    await context.addInitScript(() => {
      Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: undefined });
    });
    await context.route('http://example.test/indexeddb-unavailable', async (route) => {
      await route.fulfill({
        body: createChatWebAppHtml(RIVET_WEB_APP_CLIENT_JS),
        contentType: 'text/html',
        status: 200,
      });
    });

    const page = await context.newPage();
    await page.goto('http://example.test/indexeddb-unavailable');
    await expect(page.getByRole('alert')).toContainText(
      'Saved browser data is unavailable. Changes will use limited legacy storage for this page.',
    );
  } finally {
    await context.close();
  }
});

test('a chat-only app accepts typing after a cross-site iframe reload without a click', async ({ page }) => {
  const app = 'http://example.test/apps/chat';
  const host = 'http://parent.test/story';
  await page.route(app, (route) =>
    route.fulfill({ contentType: 'text/html', body: createChatWebAppHtml(RIVET_WEB_APP_CLIENT_JS) }),
  );
  await page.route(host, (route) =>
    route.fulfill({ contentType: 'text/html', body: `<iframe id="app" src="${app}"></iframe>` }),
  );
  const field = page.frameLocator('#app').getByLabel('Message', { exact: true });
  await page.goto(host);
  await expect(field).toBeVisible();
  await page.reload();
  await expect(field).toBeFocused();
  await page.keyboard.type('Hello');
  await expect(field).toHaveValue('Hello');
});

// Playwright creates a fresh page for each case. Reuse only the immutable viewer bundle.
let dashboardScript: string | undefined;
async function serveDashboard(page: Page) {
  const url = 'http://example.test/apps/dashboard';
  const saved = { kind: 'query', id: '00000000-0000-4000-8000-000000000001' };
  const html = createWebAppHtml(RIVET_WEB_APP_CLIENT_JS, appStyles, {
    workflowEventDashboardPath: '/apps/dashboard/dashboard',
    uiGraph: {
      id: 'app',
      name: 'Dashboard',
      components: [
        { type: 'eventChart', id: 'chart', saved },
        { type: 'eventTable', id: 'table', saved },
        { type: 'dropdown', id: 'dropdown', label: 'Dropdown', stateKey: 'choice', items: [] },
        { type: 'input', id: 'prompt', label: 'Input', stateKey: 'prompt' },
        { type: 'button', id: 'run', label: 'Run graph', action: { type: 'runGraph', graphId: 'graph' } },
      ],
    },
  });
  const range = { from: '2026-12-14T12:05:00Z', to: '2026-12-20T12:05:00Z' };
  await page.route(url, (route) => route.fulfill({ body: html, contentType: 'text/html' }));
  const { buildDashboard } = await import(
    new URL('../../studio-server-api/scripts/build-dashboard.mjs', import.meta.url).href
  );
  dashboardScript ??= await buildDashboard();
  await page.route(url + '/dashboard.js', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: dashboardScript }),
  );
  return { url, range };
}

test('dashboard retries the saved period and clears every card when access changes', async ({ page }) => {
  const { url, range } = await serveDashboard(page);
  const denial = Promise.withResolvers<void>();
  const requests: Record<string, unknown>[] = [];
  await page.route(url + '/dashboard', async (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    if (body.componentId === 'table') {
      const attempt = requests.filter((read) => read.componentId === 'table').length;
      if (attempt === 1) return route.fulfill({ status: 429 });
      if (attempt > 2) {
        await denial.promise;
        return route.fulfill({ status: 403 });
      }
      return route.fulfill({ json: { name: 'Visits', range, table: { headers: ['Visitor'], cells: [['Blue']] } } });
    }
    return route.fulfill({
      json: {
        name: 'Count',
        range,
        chart: { metric: 'Total', dimension: '', points: [{ key: '0', label: '', value: 7 }] },
      },
    });
  });
  await page.goto(url);
  await expect(page.getByRole('alert')).toContainText('busy');
  await page.getByRole('button', { name: 'Retry' }).click();
  const table = page.getByRole('region', { name: 'Visits' });
  await expect(table.getByRole('cell')).toHaveText('Blue');
  await expect(page.locator('.event-chart-single')).toHaveText('7');
  const initial = { componentId: 'table', revisionKey: 'old-revision' };
  expect(requests.filter((read) => read.componentId === 'table')).toEqual([initial, initial]);
  // A denial must also cancel the other card's queued read before it reaches the server.
  const chart = page.getByRole('region', { name: 'Count', exact: true });
  try {
    const sent = page.waitForRequest(url + '/dashboard');
    await table.getByRole('button', { name: 'Refresh' }).click();
    await sent;
    await chart.getByRole('button', { name: 'Refresh' }).click();
    await expect(chart).toHaveAttribute('aria-busy', 'true');
  } finally {
    denial.resolve();
  }
  await expect(page.getByRole('alert')).toHaveText([/Reload the app/, /Reload the app/]);
  await expect(page.locator('table, .event-chart')).toHaveCount(0);
  expect(requests.filter((read) => read.componentId === 'chart')).toHaveLength(1);
});

async function checkDashboardPaging(table: Locator) {
  const sort = table.getByRole('button', { name: /Sort this page by ID/ });
  await sort.click();
  const cells = table.getByRole('cell');
  await expect(cells.first()).toHaveText('1');
  const scroller = table.locator('.workflow-events-results');
  const offset = await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    return el.scrollTop;
  });
  expect(offset).toBeGreaterThan(0);
  await table.getByRole('button', { name: 'Next page' }).click();
  await expect(table.getByRole('button', { name: 'Previous page' })).toBeEnabled();
  await expect(scroller).toHaveJSProperty('scrollTop', 0);
  await expect(table.getByRole('columnheader')).toHaveAttribute('aria-sort', 'ascending');
  await expect(cells.first()).toHaveText('101');
  await expect(cells.nth(-2)).toHaveText('9007199254740993');
  await expect(cells.last()).toHaveText('');
  await sort.click();
  await expect(cells.first()).toHaveText('9007199254740993');
  await expect(cells.last()).toHaveText('');
}

test('dashboard cards follow the viewing zone, page results and remember the graph style', async ({ page }) => {
  const { url, range } = await serveDashboard(page);
  const reads: Record<string, unknown>[] = [];
  function expectReads(...requests: Record<string, unknown>[]) {
    const expected = requests.map((request) => ({ revisionKey: 'old-revision', ...request }));
    expect(reads).toHaveLength(expected.length);
    expect(reads.splice(0)).toEqual(expect.arrayContaining(expected));
  }
  await page.route(url + '/dashboard', (route) => {
    const body = route.request().postDataJSON();
    reads.push(body);
    const days = body.period?.last?.amount ?? 6;
    const counts = body.period?.last ? Array.from({ length: days + 1 }, (_, day) => day % 8) : [0, 12];
    return route.fulfill({
      json: {
        range: body.period?.last
          ? { ...range, from: new Date(Date.parse(range.to) - days * 86400000).toISOString() }
          : body.period ?? range,
        last: body.period?.from ? undefined : { amount: days, unit: 'days' },
        ...(body.componentId === 'chart'
          ? {
              name: 'Daily visits',
              description: 'Unique visitors by day',
              chart: {
                metric: 'Visitors',
                dimension: 'Story',
                bucket: { unit: 'day', timeZone: body.timeZone ?? 'UTC' },
                points: counts.flatMap((value, index) => {
                  const period = new Date(Date.UTC(2026, 11, 20 - days + index)).toISOString();
                  return [
                    { period, key: '0', label: body.period?.last ? 'Green' : 'Blue', value },
                    { period, key: '1', label: 'Red', value: 5 },
                  ];
                }),
              },
            }
          : {
              name: 'Visits',
              description: 'Activity <by story>',
              table: {
                headers: ['ID'],
                cells: body.cursor
                  ? [
                      [''],
                      ['9007199254740993'],
                      ['9007199254740992'],
                      ...Array.from({ length: 24 }, (_, i) => [String(124 - i)]),
                    ]
                  : [
                      [body.period?.from && body.period.from !== range.from ? 'Edited range' : '<img src=x>'],
                      ...Array.from({ length: 24 }, (_, i) => [String(24 - i)]),
                    ],
                sortKeys: body.cursor ? { 0: { 0: null } } : {},
                nextCursor: body.cursor ? null : 'page2',
              },
            }),
      },
    });
  });
  await page.goto(url);
  const chart = page.getByRole('region', { name: 'Daily visits' });
  const table = page.getByRole('region', { name: 'Visits', exact: true });
  await expect(chart.locator('strong + .workflow-event-dashboard-description')).toHaveText('Unique visitors by day');
  await expect(table.getByText('Activity <by story>', { exact: true })).toBeVisible();
  await expect(chart.getByRole('spinbutton')).toHaveValue('6');
  await expect(chart).toContainText('Day (UTC)');
  await expect(chart.locator('.event-chart-heading')).toHaveCount(0);
  await expect(table.getByRole('cell').first()).toHaveText('<img src=x>');
  await expect(page.getByRole('combobox', { name: 'Split by time' })).toHaveCount(0);
  expectReads({ componentId: 'chart' }, { componentId: 'table' });
  const background = (element: HTMLElement | SVGElement) => getComputedStyle(element).backgroundColor;
  const actionColor = await page.getByRole('button', { name: 'Run graph' }).evaluate(background);
  await expect(table.getByRole('button', { name: 'Next page' })).toHaveCSS('background-color', actionColor);
  await expect(chart.getByRole('button', { name: 'Refresh' })).toHaveCSS('background-color', actionColor);
  await expect(chart.getByRole('button', { name: /PNG/ })).toHaveCount(0);
  await expect(chart.getByRole('spinbutton')).toHaveCSS(
    'background-color',
    await page.locator('.rivet-web-app-field input').evaluate(background),
  );
  const unit = chart.locator('.workflow-events-lookback .workflow-event-select__control');
  await expect(unit).toHaveCSS(
    'background-color',
    await page.locator('.rivet-web-app-hosted-dropdown-button').evaluate(background),
  );
  for (const choice of ['weeks', 'days']) {
    await unit.click();
    await chart.locator('.workflow-event-select__menu').getByText(choice, { exact: true }).click();
    await expect(unit).toContainText(choice);
  }
  await checkDashboardPaging(table);
  expectReads({ componentId: 'table', period: range, cursor: 'page2' });
  // Saving in another tab must preserve both cards' applied instants, not advance
  // the rolling window, submit edits or carry over the previous calendar's cursor.
  await chart.getByRole('spinbutton').fill('12');
  const settings = await page.context().newPage();
  await settings.route('http://example.test/settings', (route) => route.fulfill({ body: 'Settings' }));
  await settings.goto('http://example.test/settings');
  const timeZone = 'Asia/Tbilisi';
  await settings.evaluate((zone) => localStorage.setItem('rivet.workflow-events.timeZone', zone), timeZone);
  await expect(chart).toContainText('Day (Asia/Tbilisi)');
  await expect(table.getByRole('button', { name: 'Next page' })).toBeEnabled();
  await expect(chart.getByRole('spinbutton')).toHaveValue('12');
  expectReads({ componentId: 'chart', period: range, timeZone }, { componentId: 'table', period: range, timeZone });
  const last = chart.getByRole('button', { name: 'Last', exact: true });
  await expect(last).toHaveCSS('background-color', 'rgb(255, 153, 0)');
  await expect(chart.getByRole('button', { name: 'Lines' })).toHaveCSS(
    'background-color',
    await last.evaluate(background),
  );
  await chart.getByRole('button', { name: 'Remove Red' }).click();
  await expect(chart.locator('.chart-value-label')).toHaveText(['0', '12']);
  const series = chart.getByRole('combobox', { name: 'Chart series' });
  expect(
    await series.evaluate((input) =>
      input.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
    ),
  ).toBe(true);
  const plot = chart.locator('.event-chart-plot');
  const action = chart.getByRole('menuitem', { name: 'Download PNG' });
  await plot.click({ button: 'right' });
  await expect(action).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(action).toBeHidden();
  await expect(chart.getByRole('region', { name: 'Result chart' })).toBeFocused();
  await plot.click({ button: 'right' });
  const downloaded = page.waitForEvent('download');
  await action.click();
  expect((await downloaded).suggestedFilename()).toBe('workflow-events-chart.png');
  await expect(action).toBeHidden();
  await chart.getByRole('group', { name: 'Chart type' }).getByRole('button', { name: 'Columns' }).click();
  await expect(chart.locator('.recharts-bar-rectangle path').last()).toBeVisible();
  await chart.getByRole('spinbutton').fill('24');
  await chart.getByRole('button', { name: 'Refresh' }).click();
  await expect(chart.getByRole('button', { name: 'Remove Green' })).toBeVisible();
  await chart.getByRole('button', { name: 'Remove Red' }).click();
  await expect(chart.locator('.chart-value-label')).toHaveText(Array.from({ length: 25 }, (_, i) => String(i % 8)));
  expectReads({
    componentId: 'chart',
    timeZone,
    period: { last: { amount: 24, unit: 'days' } },
  });
  await expect(table.getByRole('spinbutton')).toHaveValue('6');
  await table.getByRole('button', { name: 'Exact dates' }).click();
  const from = table.getByLabel('From (Asia/Tbilisi)');
  await expect(from).toHaveValue('2026-12-14T16:05');
  const edited = '2026-12-15T09:30';
  await from.fill(edited);
  const instant = '2026-12-15T05:30:00.000Z';
  await table.getByRole('button', { name: 'Refresh' }).click();
  await expect(table.getByRole('cell').first()).toHaveText('Edited range');
  expectReads({
    componentId: 'table',
    timeZone,
    period: { ...range, from: instant },
  });
  await page.reload();
  await expect(chart).toContainText('Day (Asia/Tbilisi)');
  await expect(table.getByRole('cell').first()).toHaveText('<img src=x>');
  expectReads({ componentId: 'chart', timeZone }, { componentId: 'table', timeZone });
  await settings.evaluate(() => localStorage.removeItem('rivet.workflow-events.timeZone'));
  await settings.close();
  await expect(chart).toContainText('Day (UTC)');
  await expect(table).toHaveAttribute('aria-busy', 'false');
  expectReads({ componentId: 'chart', period: range }, { componentId: 'table', period: range });
  await expect(chart.getByRole('button', { name: 'Columns', pressed: true })).toBeVisible();
});

test('a dashboard menu stays in view and closes when the chart scrolls away', async ({ page }) => {
  const { url, range } = await serveDashboard(page);
  await page.setViewportSize({ width: 760, height: 480 });
  await page.route(url + '/dashboard', (route) =>
    route.fulfill({
      json: {
        range,
        ...(route.request().postDataJSON().componentId === 'chart'
          ? { name: 'Count', chart: { metric: 'Total', dimension: '', points: [{ key: '0', label: '', value: 7 }] } }
          : { name: 'Visits', table: { headers: ['Visitor'], cells: Array.from({ length: 20 }, () => ['Blue']) } }),
      },
    }),
  );
  await page.goto(url);
  await expect(page.getByRole('cell').last()).toBeVisible();
  const graph = page.getByRole('region', { name: 'Result chart' });
  const action = page.getByRole('menuitem', { name: 'Download PNG' });
  await graph.click({ button: 'right' });
  await expect(action).toBeFocused();
  await page.setViewportSize({ width: 740, height: 480 });
  await expect(action).toBeHidden();
  await graph.click({ button: 'right', position: { x: 640, y: 32 } });
  await expect(action).toBeInViewport({ ratio: 1 });
  const gap = await page.getByRole('button', { name: 'Run graph' }).evaluate((button) => {
    const root = document.getElementById('app')!;
    root.scrollTop = root.scrollHeight;
    return root.getBoundingClientRect().bottom - button.getBoundingClientRect().bottom;
  });
  expect(gap).toBeGreaterThanOrEqual(40);
  await expect(graph).not.toBeInViewport();
  await expect(action).toBeHidden();
});
