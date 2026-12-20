import {
  type DataValue,
  type GraphProcessor,
  type LooseDataValue,
  type Project,
  type UiComponentId,
  type UiGraph,
  type UiGraphId,
  formatUiGraphActionBindingIssues,
  getUiGraphActionComponent,
  getUiGraphComponentActionState,
  getUiGraphInitialState,
  jsonValueToDataValue,
  normalizeProjectUiGraphs,
  normalizeUiGraph,
  RIVET_MARKDOWN_SANITIZER_POLICY,
  resolveUiGraphComponentActionInputs,
  resolveUiGraphComponentActionOutputStatePatch,
  type UiGraphActionComponent,
  validateUiGraphActionBindings,
  RIVET_WEB_APP_STATUS_FUNCTION_NAME,
  createRivetStoredValueSnapshotStore,
  type RivetStoredValueStore,
  type RivetKnowledgeStoreRegistry,
  type RivetLLMProfileHealthStore,
  rivetWebAppStatusExternalFunction,
  AgentResponseTraceCollector,
  type AgentResponseTrace,
} from '@valerypopoff/rivet2-core';
import { createProcessor, type NodeCreateProcessorOptions } from './api.js';
import {
  RIVET_WEB_APP_ASSET_CACHE_CONTROL,
  RIVET_WEB_APP_ASSET_ROUTE,
  getRivetWebAppAssetManifest,
  type RivetWebAppAsset,
} from './webAppAssets.js';

// Omit alone loses the concrete field types because the options allow arbitrary settings.
export type RivetWebAppProcessorOptions = Omit<NodeCreateProcessorOptions, 'graph'> &
  Pick<
    NodeCreateProcessorOptions,
    | 'allowUserInput'
    | 'onUserInput'
    | 'remoteDebugger'
    | 'storedValueStore'
    | 'knowledgeStores'
    | 'llmProfileHealthStore'
  >;

/** Shared by Node and Studio Server actions, including the isolated worker's owner. */
export function webAppUserInputPolicy(
  options: RivetWebAppProcessorOptions,
): NonNullable<NodeCreateProcessorOptions['allowUserInput']> {
  if (options.allowUserInput !== undefined) return options.allowUserInput;
  if (typeof options.onUserInput === 'function') return true;
  const server = options.remoteDebugger;
  if (!server) return false;
  return (processor) =>
    server.hasUserInputClient?.(processor) ??
    [...server.webSocketServer.clients].some((client) => client.readyState === client.OPEN);
}

export type RivetWebAppActionContext = {
  actionInput: Record<string, unknown>;
  component: UiGraphActionComponent;
  componentId: UiComponentId;
  request: Request;
  revisionKey?: string;
  state: Record<string, unknown>;
  uiGraph: UiGraph;
};

export type RivetWebAppProcessorOptionsResult = RivetWebAppProcessorOptions | null | undefined;

export type RivetWebAppCreateProcessorOptions =
  | RivetWebAppProcessorOptions
  | ((
      context: RivetWebAppActionContext,
    ) => Promise<RivetWebAppProcessorOptionsResult> | RivetWebAppProcessorOptionsResult);

export type RivetWebAppActionResult = {
  outputs: Record<string, DataValue>;
  statePatch: Record<string, unknown>;
  storagePatch: Record<string, unknown>;
  responseTrace?: AgentResponseTrace;
};

export type RivetWebAppHandlerOptions = {
  assetMode?: RivetWebAppAssetMode;
  basePath?: string;
  createProcessorOptions?: RivetWebAppCreateProcessorOptions;
  onActionError?: (
    context: RivetWebAppActionContext & { error: unknown; responseTrace?: AgentResponseTrace },
  ) => Promise<void> | void;
  onActionFinish?: (context: RivetWebAppActionContext & RivetWebAppActionResult) => Promise<void> | void;
  onActionStart?: (context: RivetWebAppActionContext) => Promise<void> | void;
  resolveContext?: (request: Request) => Promise<Record<string, DataValue>> | Record<string, DataValue>;
  resolveCspNonce?: (request: Request) => Promise<string | undefined> | string | undefined;
  revisionKey?: string;
  storedValueStore?: RivetStoredValueStore;
  knowledgeStores?: RivetKnowledgeStoreRegistry;
  llmProfileHealthStore?: RivetLLMProfileHealthStore;
  uiGraphId?: UiGraphId | string;
};

export type RivetWebAppAssetMode = 'external' | 'inline';

export type RivetWebAppActionTransport =
  | { type: 'http'; actionPath: string }
  | { type: 'websocket'; socketPath: string };

type RivetWebAppHtmlBaseOptions = {
  actionPath?: string;
  actionTransport?: RivetWebAppActionTransport;
  workflowEventDashboardPath?: string;
  cspNonce?: string;
  revisionKey?: string;
};

export type RenderRivetWebAppHtmlOptions = RivetWebAppHtmlBaseOptions &
  ({ assetBasePath: string; assetMode: 'external' } | { assetBasePath?: never; assetMode?: 'inline' });

export type RivetWebAppHandler = {
  handleRequest(request: Request): Promise<Response>;
};

type RunActionRequestBody = {
  componentId?: string;
  revisionKey?: string;
  state?: Record<string, unknown>;
  storage?: Record<string, unknown>;
};

export type RunRivetWebAppActionOptions = {
  callParent?: (...args: unknown[]) => Promise<DataValue>;
  componentId?: string;
  createProcessorOptions?: RivetWebAppCreateProcessorOptions;
  onActionError?: RivetWebAppHandlerOptions['onActionError'];
  onActionFinish?: RivetWebAppHandlerOptions['onActionFinish'];
  onActionStart?: RivetWebAppHandlerOptions['onActionStart'];
  request?: Request;
  requestRevisionKey?: string;
  resolveContext?: RivetWebAppHandlerOptions['resolveContext'];
  revisionKey?: string;
  state?: Record<string, unknown>;
  storedValueStore?: RivetStoredValueStore;
  knowledgeStores?: RivetKnowledgeStoreRegistry;
  llmProfileHealthStore?: RivetLLMProfileHealthStore;
  storage?: Record<string, unknown>;
  uiGraph: UiGraph;
};

export type RivetWebAppActionController = Pick<
  GraphProcessor,
  'on' | 'abort' | 'isRunning' | 'waitForRunCompletion' | 'getRunCostSnapshot'
>;
export type PreparedRivetWebAppAction<T extends RivetWebAppActionController = GraphProcessor> = {
  context: RivetWebAppActionContext;
  dispose(): void;
  processor: T;
  run(): Promise<RivetWebAppActionResult>;
};

export class RivetWebAppActionHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'RivetWebAppActionHttpError';
  }
}

const actionErrorResponseTraces = new WeakMap<object, AgentResponseTrace>();

function attachActionResponseTrace(error: unknown, responseTrace: AgentResponseTrace | undefined): unknown {
  if (responseTrace == null) return error;
  const target =
    (typeof error === 'object' && error != null) || typeof error === 'function'
      ? (error as object)
      : new Error(String(error));
  actionErrorResponseTraces.set(target, responseTrace);
  return target;
}

/** Returns privacy-bounded response diagnostics retained for a failed web-app action. */
export function getRivetWebAppActionErrorResponseTrace(error: unknown): AgentResponseTrace | undefined {
  return (typeof error === 'object' && error != null) || typeof error === 'function'
    ? actionErrorResponseTraces.get(error as object)
    : undefined;
}
export { attachActionResponseTrace as attachRivetWebAppActionErrorResponseTrace };

export function createRivetWebAppHandler(
  project: Project,
  options: RivetWebAppHandlerOptions = {},
): RivetWebAppHandler {
  const normalizedProject = normalizeProjectUiGraphs(project);
  const basePath = normalizeBasePath(options.basePath ?? '/');
  const assetMode = options.assetMode ?? 'inline';

  return {
    async handleRequest(request: Request): Promise<Response> {
      const url = new URL(request.url);
      const routePath = stripBasePath(url.pathname, basePath);

      if (routePath == null) {
        return jsonResponse({ error: 'Not found' }, 404);
      }

      if (
        assetMode === 'external' &&
        (request.method === 'GET' || request.method === 'HEAD') &&
        routePath.startsWith(`${RIVET_WEB_APP_ASSET_ROUTE}/`)
      ) {
        return serveRivetWebAppAsset(request, routePath.slice(RIVET_WEB_APP_ASSET_ROUTE.length + 1));
      }

      if (request.method === 'GET' && (routePath === '/' || routePath === '')) {
        const uiGraph = resolveUiGraph(normalizedProject, options.uiGraphId);
        if (!uiGraph) {
          return htmlResponse(renderErrorHtml('Rivet web app not found'), 404);
        }

        const htmlOptions: RenderRivetWebAppHtmlOptions = {
          actionPath: joinUrlPath(basePath, '/actions/run'),
          cspNonce: await options.resolveCspNonce?.(request),
          revisionKey: options.revisionKey,
          ...(assetMode === 'external'
            ? {
                assetBasePath: joinUrlPath(basePath, RIVET_WEB_APP_ASSET_ROUTE),
                assetMode,
              }
            : { assetMode }),
        };
        return htmlResponse(renderRivetWebAppHtml(uiGraph, htmlOptions));
      }

      if (request.method === 'GET' && routePath === '/app.json') {
        const uiGraph = resolveUiGraph(normalizedProject, options.uiGraphId);
        return uiGraph ? jsonResponse(uiGraph) : jsonResponse({ error: 'Rivet web app not found' }, 404);
      }

      if (request.method === 'POST' && routePath === '/actions/run') {
        const uiGraph = resolveUiGraph(normalizedProject, options.uiGraphId);
        if (!uiGraph) {
          return jsonResponse({ error: 'Rivet web app not found' }, 404);
        }

        try {
          const body = await readActionRequestBody(request);
          const result = await runRivetWebAppAction(normalizedProject, {
            componentId: body.componentId,
            createProcessorOptions: options.createProcessorOptions,
            onActionError: options.onActionError,
            onActionFinish: options.onActionFinish,
            onActionStart: options.onActionStart,
            request,
            requestRevisionKey: body.revisionKey,
            resolveContext: options.resolveContext,
            revisionKey: options.revisionKey,
            state: body.state,
            storedValueStore: options.storedValueStore,
            knowledgeStores: options.knowledgeStores,
            llmProfileHealthStore: options.llmProfileHealthStore,
            storage: body.storage,
            uiGraph,
          });

          return jsonResponse(result);
        } catch (error) {
          const errorCode = getActionErrorCode(error);
          const responseTrace = getRivetWebAppActionErrorResponseTrace(error);
          return jsonResponse(
            {
              error: error instanceof Error ? error.message : String(error),
              ...(errorCode ? { code: errorCode } : {}),
              ...(responseTrace == null ? {} : { responseTrace }),
            },
            getActionErrorStatus(error),
          );
        }
      }

      return jsonResponse({ error: 'Not found' }, 404);
    },
  };
}

export async function runRivetWebAppAction(
  project: Project,
  options: RunRivetWebAppActionOptions,
): Promise<RivetWebAppActionResult> {
  return (await prepareRivetWebAppAction(project, options)).run();
}

/**
 * Resolves and validates a UI action without running it. Hosts can attach
 * recorders, telemetry, or progress listeners to the returned processor before
 * calling run(). A host that abandons the prepared action must call dispose().
 * HTTP and WebSocket transports share identical action semantics.
 */
export function resolveRivetWebAppActionContext({
  componentId,
  request,
  requestRevisionKey,
  revisionKey,
  state = {},
  uiGraph,
}: Pick<
  RunRivetWebAppActionOptions,
  'componentId' | 'request' | 'requestRevisionKey' | 'revisionKey' | 'state' | 'uiGraph'
>): RivetWebAppActionContext {
  const actionRequest = request ?? new Request('https://rivet.local/web-app-action');
  const receivedState = normalizeActionState(state);
  const normalizedUiGraph = normalizeUiGraph(uiGraph);

  if (revisionKey != null && requestRevisionKey !== revisionKey) {
    throw new RivetWebAppActionHttpError('Rivet web app revision mismatch.', 409, 'revision_mismatch');
  }

  if (typeof componentId !== 'string' || !componentId) {
    throw new Error('Missing componentId.');
  }

  const resolvedComponentId = componentId as UiComponentId;
  const component = getUiGraphActionComponent(normalizedUiGraph, resolvedComponentId);
  if (!component) {
    throw new Error('UI action component not found.');
  }

  if (component.action.type !== 'runGraph') {
    throw new Error(`Unsupported UI action type: ${component.action.type}`);
  }

  if (!component.action.graphId) {
    throw new Error('This UI action is not connected to a graph.');
  }

  const actionState = getUiGraphComponentActionState(component, receivedState);
  const rawInputs = resolveUiGraphComponentActionInputs(component, actionState);
  return {
    actionInput: rawInputs,
    component,
    componentId: resolvedComponentId,
    request: actionRequest,
    revisionKey,
    state: actionState,
    uiGraph: normalizedUiGraph,
  };
}

export async function prepareRivetWebAppAction(
  project: Project,
  options: RunRivetWebAppActionOptions,
): Promise<PreparedRivetWebAppAction> {
  const {
    createProcessorOptions,
    onActionError,
    onActionFinish,
    onActionStart,
    resolveContext,
    storedValueStore,
    callParent,
    knowledgeStores,
    llmProfileHealthStore,
    storage = {},
  } = options;
  const actionContext = resolveRivetWebAppActionContext(options);
  const { request: actionRequest, component, state: actionState, actionInput: rawInputs } = actionContext;

  try {
    assertRivetWebAppActionBindings(project, actionContext);

    const processorOptions = await resolveProcessorOptions(createProcessorOptions, actionContext);
    const context = (processorOptions.context ?? (resolveContext ? await resolveContext(actionRequest) : {})) as Record<
      string,
      LooseDataValue
    >;
    const inputs = (processorOptions.inputs ??
      Object.fromEntries(
        Object.entries(rawInputs).map(([key, value]) => [key, jsonValueToDataValue(value)]),
      )) as Record<string, LooseDataValue>;
    const sourceAbortSignal = (processorOptions as { abortSignal?: AbortSignal }).abortSignal ?? actionRequest.signal;
    sourceAbortSignal.throwIfAborted();
    const actionAbortController = new AbortController();
    const hostStoredValueStore = processorOptions.storedValueStore ?? storedValueStore;
    const hostKnowledgeStores = processorOptions.knowledgeStores ?? knowledgeStores;
    const hostLLMProfileHealthStore = processorOptions.llmProfileHealthStore ?? llmProfileHealthStore;
    // A host store fully replaces browser persistence, including the untrusted browser snapshot.
    const browserStoredValues = hostStoredValueStore
      ? undefined
      : createRivetStoredValueSnapshotStore(normalizeActionStorage(storage));
    const processorRunner = createProcessor(project, {
      ...processorOptions,
      allowUserInput: webAppUserInputPolicy(processorOptions),
      abortSignal: actionAbortController.signal,
      context,
      externalFunctions: {
        callParent: async (_context, ...args) => {
          if (!callParent)
            throw new Error('callParent requires a web app embedded in an iframe with WebSocket actions.');
          return callParent(...args);
        },
        ...(processorOptions.externalFunctions ?? {}),
        [RIVET_WEB_APP_STATUS_FUNCTION_NAME]: rivetWebAppStatusExternalFunction,
      },
      graph: component.action.graphId,
      inputs,
      returnWhenGraphOutputsReady: true,
      storedValueStore: hostStoredValueStore ?? browserStoredValues!.store,
      knowledgeStores: hostKnowledgeStores,
      llmProfileHealthStore: hostLLMProfileHealthStore,
    });
    const responseTraceCollector =
      component.type === 'chat' && component.allowResponseInspection === true
        ? new AgentResponseTraceCollector(processorRunner.processor)
        : undefined;
    let started = false;
    let disposed = false;

    return {
      context: actionContext,
      dispose() {
        if (started || disposed) return;
        disposed = true;
        actionAbortController.abort(new Error('Prepared Rivet web app action disposed before execution.'));
        responseTraceCollector?.dispose();
        processorRunner.dispose();
      },
      processor: processorRunner.processor,
      async run() {
        if (disposed) {
          throw new Error('This prepared Rivet web app action has been disposed.');
        }
        if (started) {
          throw new Error('This prepared Rivet web app action has already been run.');
        }
        started = true;
        let processorRunStarted = false;
        const forwardAbort = () => actionAbortController.abort(sourceAbortSignal.reason);
        const removeAbortForwarding = () => sourceAbortSignal.removeEventListener('abort', forwardAbort);
        sourceAbortSignal.addEventListener('abort', forwardAbort, { once: true });

        try {
          sourceAbortSignal.throwIfAborted();
          await callActionHook(onActionStart, actionContext);
          processorRunStarted = true;
          const outputs = await processorRunner.run();
          const responseTrace = responseTraceCollector?.build();
          const result = {
            outputs,
            statePatch: resolveUiGraphComponentActionOutputStatePatch(component, outputs, actionState),
            storagePatch: browserStoredValues?.getPatch() ?? {},
            ...(responseTrace == null ? {} : { responseTrace }),
          };
          await callActionHook(onActionFinish, { ...actionContext, ...result });
          return result;
        } catch (error) {
          const responseTrace = responseTraceCollector?.build();
          const tracedError = attachActionResponseTrace(error, responseTrace);
          await callActionHook(onActionError, {
            ...actionContext,
            error: tracedError,
            ...(responseTrace == null ? {} : { responseTrace }),
          });
          throw tracedError;
        } finally {
          if (!processorRunStarted) {
            removeAbortForwarding();
            responseTraceCollector?.dispose();
            processorRunner.dispose();
          } else if (processorRunner.processor.isRunning) {
            // An early web-app result does not end the processor lifecycle. Keep
            // request/session cancellation wired until its async branches settle.
            void processorRunner.processor
              .waitForRunCompletion()
              .catch(() => undefined)
              .finally(() => {
                removeAbortForwarding();
                responseTraceCollector?.dispose();
              });
          } else {
            removeAbortForwarding();
            responseTraceCollector?.dispose();
          }
        }
      },
    };
  } catch (error) {
    await callActionHook(onActionError, { ...actionContext, error });
    throw error;
  }
}

export function assertRivetWebAppActionBindings(project: Project, context: RivetWebAppActionContext): void {
  const bindingErrors = validateUiGraphActionBindings(project, context.uiGraph, context.componentId);
  if (bindingErrors.length)
    throw new RivetWebAppActionHttpError(
      `Invalid web app ${context.component.type} bindings: ${formatUiGraphActionBindingIssues(bindingErrors)}`,
      400,
      context.component.type === 'button' ? 'invalid_button_bindings' : 'invalid_chat_bindings',
    );
}

function resolveUiGraph(project: Project, uiGraphId: UiGraphId | string | undefined): UiGraph | undefined {
  return uiGraphId ? project.uiGraphs?.[uiGraphId as UiGraphId] : Object.values(project.uiGraphs ?? {})[0];
}

export function renderRivetWebAppHtml(uiGraph: UiGraph, options: RenderRivetWebAppHtmlOptions): string {
  const normalizedUiGraph = normalizeUiGraph(uiGraph);
  const actionTransport = resolveActionTransport(options);
  const manifest = getRivetWebAppAssetManifest();
  const nonceAttribute = getNonceAttribute(options.cspNonce);
  const bootstrap = escapeHtml(
    JSON.stringify({
      actionPath: actionTransport.type === 'http' ? actionTransport.actionPath : options.actionPath,
      actionTransport,
      workflowEventDashboardPath: options.workflowEventDashboardPath,
      initialState: getUiGraphInitialState(normalizedUiGraph),
      markdownSanitizerPolicy: RIVET_MARKDOWN_SANITIZER_POLICY,
      revisionKey: options.revisionKey,
      uiGraph: normalizedUiGraph,
    }),
  );
  const styleMarkup =
    options.assetMode === 'external'
      ? renderExternalStylesheet(manifest.styles, options.assetBasePath)
      : `<style${nonceAttribute}>${styleForHtml(manifest.styles.content)}</style>`;
  const scriptMarkup = [manifest.marked, manifest.domPurify, manifest.client]
    .map((asset) =>
      options.assetMode === 'external'
        ? renderExternalScript(asset, options.assetBasePath, nonceAttribute)
        : `<script${nonceAttribute}>${scriptForHtml(asset.content)}</script>`,
    )
    .join('\n  ');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(normalizedUiGraph.name)}</title>
  ${styleMarkup}
</head>
<body>
  <div id="app" class="rivet-web-app-root" data-rivet-web-app-config="${bootstrap}"></div>
  ${scriptMarkup}
</body>
</html>`;
}

function resolveActionTransport(options: RivetWebAppHtmlBaseOptions): RivetWebAppActionTransport {
  const transport: unknown =
    options.actionTransport ?? (options.actionPath ? { type: 'http', actionPath: options.actionPath } : undefined);
  if (!isRecord(transport)) {
    throw new Error('Rivet web app HTML requires an actionPath or actionTransport.');
  }
  if (transport.type === 'http' && typeof transport.actionPath === 'string' && transport.actionPath.trim()) {
    const actionPath = transport.actionPath.trim();
    if (hasSupportedTransportProtocol(actionPath, ['http:', 'https:'])) {
      return { type: 'http', actionPath };
    }
  }
  if (transport.type === 'websocket' && typeof transport.socketPath === 'string' && transport.socketPath.trim()) {
    const socketPath = transport.socketPath.trim();
    if (hasSupportedTransportProtocol(socketPath, ['http:', 'https:', 'ws:', 'wss:'])) {
      return { type: 'websocket', socketPath };
    }
  }
  throw new Error('Rivet web app actionTransport must define a valid HTTP actionPath or HTTP/WebSocket socketPath.');
}

function hasSupportedTransportProtocol(path: string, protocols: string[]): boolean {
  try {
    return protocols.includes(new URL(path, 'https://rivet.invalid').protocol);
  } catch {
    return false;
  }
}

async function readActionRequestBody(request: Request): Promise<RunActionRequestBody> {
  try {
    const body = await request.json();
    if (!isRecord(body)) {
      throw new RivetWebAppActionHttpError('Invalid action request body.', 400);
    }

    const componentId = body.componentId;
    const revisionKey = body.revisionKey;

    if (componentId != null && typeof componentId !== 'string') {
      throw new RivetWebAppActionHttpError('Invalid componentId.', 400);
    }

    if (revisionKey != null && typeof revisionKey !== 'string') {
      throw new RivetWebAppActionHttpError('Invalid revisionKey.', 400);
    }

    return {
      componentId: componentId ?? undefined,
      revisionKey: revisionKey ?? undefined,
      state: normalizeActionState(body.state),
      storage: normalizeActionStorage(body.storage),
    };
  } catch (error) {
    if (error instanceof RivetWebAppActionHttpError) {
      throw error;
    }

    throw new RivetWebAppActionHttpError('Invalid JSON request body.', 400);
  }
}

function normalizeActionState(state: unknown): Record<string, unknown> {
  if (state == null) {
    return {};
  }

  if (isRecord(state)) {
    return state;
  }

  throw new RivetWebAppActionHttpError('Invalid action state.', 400);
}

function normalizeActionStorage(storage: unknown): Record<string, unknown> {
  if (storage == null) return {};
  if (isRecord(storage)) return storage;
  throw new RivetWebAppActionHttpError('Invalid action storage.', 400);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function getActionErrorStatus(error: unknown): number {
  return error instanceof RivetWebAppActionHttpError ? error.status : 400;
}

function getActionErrorCode(error: unknown): string | undefined {
  return error instanceof RivetWebAppActionHttpError ? error.code : undefined;
}

async function resolveProcessorOptions(
  createProcessorOptions: RivetWebAppCreateProcessorOptions | undefined,
  context: RivetWebAppActionContext,
): Promise<RivetWebAppProcessorOptions> {
  if (!createProcessorOptions) {
    return {};
  }

  const options =
    typeof createProcessorOptions === 'function' ? await createProcessorOptions(context) : createProcessorOptions;
  if (options == null) {
    return {};
  }

  const { graph: _ignoredGraph, ...processorOptions } = options as RivetWebAppProcessorOptions & { graph?: unknown };
  return processorOptions;
}

async function callActionHook<TContext>(
  hook: ((context: TContext) => Promise<void> | void) | undefined,
  context: TContext,
): Promise<void> {
  try {
    await hook?.(context);
  } catch {
    // Web app action hooks are observability-only; route policy stays wrapper-owned.
  }
}

function renderErrorHtml(message: string): string {
  return `<!doctype html><meta charset="utf-8"><title>Rivet web app</title><body>${escapeHtml(message)}</body>`;
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
    status,
  });
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    headers: { 'content-type': 'application/json; charset=utf-8' },
    status,
  });
}

function normalizeBasePath(basePath: string): string {
  const normalized = `/${basePath}`.replace(/\/+/g, '/').replace(/\/$/, '');
  return normalized || '/';
}

function stripBasePath(pathname: string, basePath: string): string | null {
  if (basePath === '/') {
    return pathname || '/';
  }

  if (pathname === basePath) {
    return '/';
  }

  return pathname.startsWith(`${basePath}/`) ? pathname.slice(basePath.length) : null;
}

function joinUrlPath(basePath: string, path: string): string {
  return `${basePath === '/' ? '' : basePath}/${path}`.replace(/\/+/g, '/');
}

function scriptForHtml(script: string): string {
  return script.replace(/<\/script/gi, '<\\/script');
}

function styleForHtml(style: string): string {
  return style.replace(/<\/style/gi, '<\\/style');
}

function serveRivetWebAppAsset(request: Request, fileName: string): Response {
  const asset = Object.values(getRivetWebAppAssetManifest()).find((candidate) => candidate.fileName === fileName);
  if (!asset) {
    return request.method === 'HEAD'
      ? new Response(null, { headers: { 'content-type': 'application/json; charset=utf-8' }, status: 404 })
      : jsonResponse({ error: 'Not found' }, 404);
  }

  const headers = new Headers({
    'cache-control': RIVET_WEB_APP_ASSET_CACHE_CONTROL,
    'content-type': asset.contentType,
    etag: asset.etag,
    'x-content-type-options': 'nosniff',
  });
  const requestEtags = request.headers
    .get('if-none-match')
    ?.split(',')
    .map((etag) => etag.trim());
  if (requestEtags?.some((etag) => etag === '*' || etag.replace(/^W\//, '') === asset.etag)) {
    return new Response(null, { headers, status: 304 });
  }
  return new Response(request.method === 'HEAD' ? null : asset.content, { headers });
}

function renderExternalStylesheet(asset: RivetWebAppAsset, assetBasePath: string): string {
  return `<link rel="stylesheet" href="${escapeHtml(joinAssetUrl(assetBasePath, asset.fileName))}" integrity="${asset.integrity}" crossorigin="anonymous" />`;
}

function renderExternalScript(asset: RivetWebAppAsset, assetBasePath: string, nonceAttribute: string): string {
  return `<script${nonceAttribute} src="${escapeHtml(joinAssetUrl(assetBasePath, asset.fileName))}" integrity="${asset.integrity}" crossorigin="anonymous"></script>`;
}

function joinAssetUrl(basePath: string, fileName: string): string {
  return `${basePath.replace(/\/+$/, '')}/${fileName}`;
}

function getNonceAttribute(nonce: string | undefined): string {
  return nonce ? ` nonce="${escapeHtml(nonce)}"` : '';
}

function escapeHtml(value: unknown): string {
  return `${value ?? ''}`
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
