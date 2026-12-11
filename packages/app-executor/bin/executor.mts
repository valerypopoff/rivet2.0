import { AcceptedWork, ProcessRetirement } from '../../studio-server-shared/process-retirement.js';
import {
  startDebuggerServer,
  getGraphOutputStatus,
  createProcessor,
  assembleRegistry,
  resolveBuiltInPlugin,
  DebuggerDatasetProvider,
  NodeProjectReferenceLoader,
  loadProjectBundle,
  DebuggerSessions,
} from '@valerypopoff/rivet2-node';
import * as Rivet from '@valerypopoff/rivet2-core';
import {
  getError,
  logRuntimeDebug,
  logRuntimeError,
  logRuntimeInfo,
  logRuntimeWarn,
  summarizePortMapForLog,
  type RivetPluginInitializer,
  type PluginLoadSpec,
} from '@valerypopoff/rivet2-core';
import { match } from 'ts-pattern';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import { platform, homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { AppExecutorWorkerCodeRunner } from './AppExecutorWorkerCodeRunner.mjs';
import {
  prewarmSharedAppExecutorCodeWorkerPool,
  shutdownSharedAppExecutorCodeWorkerPool,
} from './codeRunnerWorkerPool.mjs';
import { parseExecutorHostFromArgs, parseExecutorPortFromArgs } from './executorConfig.mjs';
import { getAppExecutorHostOptions, markAppExecutorModuleLoaded } from './executorHostState.mjs';
import { assertLocalMetadataExecutorAdmission } from './localMetadataAdmission.mjs';

markAppExecutorModuleLoaded();

type AppExecutorDebugger = ReturnType<typeof startDebuggerServer>;
type AppExecutorDebuggerOptions = NonNullable<Parameters<typeof startDebuggerServer>[0]>;
type AppExecutorClient = Parameters<NonNullable<AppExecutorDebuggerOptions['dynamicGraphRun']>>[0]['client'];
type AppExecutorProcessor = ReturnType<typeof createProcessor>['processor'];
const processorsByClient = new WeakMap<AppExecutorClient, Set<AppExecutorProcessor>>();
const clientByProcessor = new WeakMap<AppExecutorProcessor, AppExecutorClient>();
const datasetProvidersByClient = new WeakMap<AppExecutorClient, DebuggerDatasetProvider>();
const debuggerStatesByClient = new WeakMap<
  AppExecutorClient,
  { uploadedProject: Rivet.Project | undefined; settings: Rivet.Settings | undefined }
>();
const editorExecutionCachesByClient = new WeakMap<AppExecutorClient, Map<string, Map<string, unknown>>>();
const sharedCodeWorkerPoolReady = prewarmSharedAppExecutorCodeWorkerPool().catch((error) => {
  logRuntimeError('Failed to prewarm app-executor code workers.', error);
});

function normalizeLLMProfileHealthExecutionCorrelationId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= 200 ? normalized : undefined;
}

function getEditorExecutionCache(client: AppExecutorClient, project: Rivet.Project) {
  let cachesByProjectId = editorExecutionCachesByClient.get(client);
  if (!cachesByProjectId) {
    cachesByProjectId = new Map<string, Map<string, unknown>>();
    editorExecutionCachesByClient.set(client, cachesByProjectId);
  }

  let cache = cachesByProjectId.get(project.metadata.id);

  if (!cache) {
    cache = new Map<string, unknown>();
    cachesByProjectId.set(project.metadata.id, cache);
  }

  return cache;
}

/**
 * Dynamically import a module and resolve its default export. Handles the
 * CJS/ESM interop case where `import()` may wrap the real default in an
 * extra `{ default: ... }` layer depending on the module format of the target.
 */
async function importPluginInitializer(specifier: string, pluginId: string): Promise<RivetPluginInitializer> {
  const imported = (await import(specifier)) as {
    default: RivetPluginInitializer | { default: RivetPluginInitializer };
  };
  const mod =
    typeof imported.default === 'function'
      ? imported.default
      : (imported.default as { default: RivetPluginInitializer }).default;
  if (typeof mod !== 'function') {
    throw new Error(`Plugin ${pluginId} does not export a valid initializer function`);
  }
  return mod;
}

// Roughly https://github.com/demurgos/appdata-path/blob/master/lib/index.js but appdata local and .local/share, try to match `dirs` from rust
function getAppDataLocalPath() {
  const identifier = 'com.valerypopoff.rivet2';
  return match(platform())
    .with('win32', () => join(homedir(), 'AppData', 'Local', identifier))
    .with('darwin', () => join(homedir(), 'Library', 'Application Support', identifier))
    .with('linux', () => join(homedir(), '.local', 'share', identifier))
    .otherwise(() => {
      if (platform().startsWith('win')) {
        return join(homedir(), 'AppData', 'Local', identifier);
      } else {
        return join(homedir(), '.local', 'share', identifier);
      }
    });
}

const executorArgs = process.argv.slice(2);
const editorAcceptedWork = new AcceptedWork();
const resumableSessions = process.env.RIVET_HA_PROTOCOL === '1' ? new DebuggerSessions() : undefined;
const retirement =
  process.env.RIVET_ROLLING_RETIREMENT_PROTOCOL === '1'
    ? new ProcessRetirement(
        process.env.RIVET_PROCESS_INCARNATION ?? '',
        () => {
          editorAcceptedWork.beginDrain();
          resumableSessions?.beginRetirement();
          executorWebSocketReady = false;
        },
        async () => {
          await editorAcceptedWork.drain();
          await getAppExecutorHostOptions().onShutdown?.();
        },
      )
    : undefined;
const port = parseExecutorPortFromArgs(executorArgs);
const host = parseExecutorHostFromArgs(executorArgs);
const executorReadyMessage = `Rivet app executor websocket listening on ${host}:${port}`;
let executorWebSocketReady = false;
let exitingAfterStartupError = false;

let restoreEditorActivity = 0;
(
  globalThis as typeof globalThis & { __rivetLegacyRestoreEditorActivity?: () => number }
).__rivetLegacyRestoreEditorActivity = () => restoreEditorActivity;
function acquireVmMigrationEditorLease(): (() => void) | null {
  const releaseWork = editorAcceptedWork.acquire();
  if (!releaseWork) return null;
  try {
    const releaseLease = acquireMigrationLease();
    if (!releaseLease) {
      releaseWork();
      return null;
    }
    return () => {
      try {
        releaseLease();
      } catch (error) {
        if (retirement) editorAcceptedWork.fail(getError(error));
        throw error;
      } finally {
        releaseWork();
      }
    };
  } catch (error) {
    releaseWork();
    throw error;
  }
}
function acquireMigrationLease(): (() => void) | null {
  if ((globalThis as typeof globalThis & { __rivetLegacyRestorePaused?: boolean }).__rivetLegacyRestorePaused)
    return null;
  const controlRoot = process.env.RIVET_VM_MIGRATION_CONTROL_ROOT?.trim();
  if (process.env.RIVET_RUNTIME_PROCESS_ROLE !== 'executor' || !controlRoot) {
    restoreEditorActivity++;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        restoreEditorActivity--;
      }
    };
  }
  const activeRoot = join(controlRoot, 'vm-migration-active-editor-runs');
  mkdirSync(activeRoot, { recursive: true });
  const leasePath = join(activeRoot, `${process.pid}-${randomUUID()}`);
  writeFileSync(leasePath, '', { flag: 'wx', mode: 0o600 });
  const release = () => rmSync(leasePath, { force: true });
  // Creating the lease before checking the marker closes the race with the
  // API's maintenance barrier: a run is either rejected or visible to drain.
  let maintenance = false;
  try {
    maintenance = true;
    lstatSync(join(controlRoot, 'vm-migration-maintenance.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') maintenance = false;
    else {
      release();
      throw error;
    }
  }
  if (maintenance) {
    release();
    return null;
  }
  try {
    assertLocalMetadataExecutorAdmission();
  } catch (error) {
    release();
    throw error;
  }
  return release;
}

process.on('unhandledRejection', (reason) => {
  handleTopLevelSidecarError('Unhandled promise rejection in app executor sidecar.', reason);
});

process.on('uncaughtException', (error) => {
  handleTopLevelSidecarError('Uncaught exception in app executor sidecar.', error);
});

function handleTopLevelSidecarError(message: string, error: unknown) {
  logRuntimeError(message, error);

  if (!executorWebSocketReady && !exitingAfterStartupError) {
    exitingAfterStartupError = true;
    process.exitCode = 1;
    setImmediate(() => process.exit(1));
  }
}

function sendGraphRunError(client: { send(data: string): void }, requestId: Rivet.RemoteRunRequestId, error: unknown) {
  try {
    const send = resumableSessions
      ? (payload: string) => resumableSessions.send(client as AppExecutorClient, payload)
      : (payload: string) => client.send(payload);
    send(
      JSON.stringify({
        message: 'error',
        data: {
          error: getError(error).toString(),
        },
        requestId,
      }),
    );
  } catch (sendError) {
    logRuntimeError('Failed to report graph run error to executor client.', sendError, { requestId });
  }
}

function trackClientProcessor(client: AppExecutorClient, processor: AppExecutorProcessor) {
  let processors = processorsByClient.get(client);
  if (!processors) {
    processors = new Set();
    processorsByClient.set(client, processors);
  }

  processors.add(processor);
  clientByProcessor.set(processor, client);
}

function untrackClientProcessor(processor: AppExecutorProcessor) {
  const client = clientByProcessor.get(processor);
  clientByProcessor.delete(processor);

  if (!client) {
    return;
  }

  const processors = processorsByClient.get(client);
  processors?.delete(processor);
  if (processors?.size === 0) {
    processorsByClient.delete(client);
  }
}

function getDatasetProviderForClient(client: AppExecutorClient) {
  let provider = datasetProvidersByClient.get(client);
  if (!provider) {
    provider = new DebuggerDatasetProvider();
    datasetProvidersByClient.set(client, provider);
  }

  return provider;
}

function getDebuggerStateForClient(client: AppExecutorClient) {
  let state = debuggerStatesByClient.get(client);
  if (!state) {
    state = { uploadedProject: undefined, settings: undefined };
    debuggerStatesByClient.set(client, state);
  }

  return state;
}

function createClientScopedDebugger(client: AppExecutorClient): AppExecutorDebugger {
  return {
    ...rivetDebugger,
    attach(processor, requestId) {
      trackClientProcessor(client, processor);
      try {
        rivetDebugger.attach(processor, requestId);
      } catch (error) {
        untrackClientProcessor(processor);
        throw error;
      }
    },
    detach(processor) {
      rivetDebugger.detach(processor);
      untrackClientProcessor(processor);
    },
  };
}

const rivetDebugger = startDebuggerServer({
  authorizeClient: getAppExecutorHostOptions().authorizeClient,
  sessions: resumableSessions,
  isAcceptingConnections: resumableSessions
    ? (request) => resumableSessions.canAccept(request, editorAcceptedWork.isAccepting)
    : retirement
      ? () => editorAcceptedWork.isAccepting
      : undefined,
  port,
  host,
  allowGraphUpload: true,
  getClientDebuggerState: getDebuggerStateForClient,
  getDatasetProviderForClient,
  getClientsForProcessor: (processor, fallbackClients) => {
    const client = clientByProcessor.get(processor);
    return client ? [client] : fallbackClients;
  },
  getProcessorsForClient: (client, fallbackProcessors) => {
    const processors = processorsByClient.get(client);
    if (!processors) {
      return [];
    }

    return fallbackProcessors.filter((processor) => processors.has(processor));
  },
  dynamicGraphRun: async ({
    client,
    requestId,
    graphId,
    inputs,
    runToNodeIds,
    preloadData,
    frozenNodeOutputs,
    contextValues,
    projectPath,
    projectBundle,
    useEditorCache,
    captureNodeTimings,
    recordSubgraphProjectRuns,
    evaluation,
    llmProfileHealthExecutionCorrelationId: requestedLLMProfileHealthExecutionCorrelationId,
    returnWhenGraphOutputsReady,
    webAppStorage: initialWebAppStorage,
  }) => {
    logRuntimeInfo(`Running graph ${graphId}`, {
      requestId,
      inputCount: Object.keys(inputs ?? {}).length,
      runToNodeCount: runToNodeIds?.length ?? 0,
      preloadNodeCount: Object.keys(preloadData ?? {}).length,
      contextValueCount: Object.keys(contextValues ?? {}).length,
      hasProjectPath: projectPath != null,
    });
    logRuntimeDebug('Graph input summary', {
      requestId,
      inputs: summarizePortMapForLog(inputs),
    });

    const debuggerState = getDebuggerStateForClient(client);
    const project = debuggerState.uploadedProject;

    if (project === undefined) {
      logRuntimeWarn(`Cannot run graph ${graphId} because no project is uploaded.`);
      sendGraphRunError(client, requestId, new Error(`Cannot run graph ${graphId} because no project is uploaded.`));
      return;
    }

    let releaseMigrationLease: (() => void) | null;
    try {
      releaseMigrationLease = acquireVmMigrationEditorLease();
    } catch (error) {
      sendGraphRunError(client, requestId, error);
      return;
    }
    if (!releaseMigrationLease) {
      sendGraphRunError(
        client,
        requestId,
        new Error(
          editorAcceptedWork.isAccepting
            ? 'Rivet Server is paused for storage migration.'
            : 'Rivet Server executor is retiring.',
        ),
      );
      return;
    }
    const releaseSession = resumableSessions?.retain(client);

    let processorForConsole: ReturnType<typeof createProcessor>['processor'] | undefined;
    let observedRunFailure: unknown;
    let observedRunOutputs: Record<string, Rivet.DataValue> | undefined;
    const observedRunStartedAt = performance.now();
    const bundlePreparation = projectBundle ? new AbortController() : undefined;
    let preparingBundle = projectBundle != null;
    const abortBundlePreparation = () => bundlePreparation?.abort();
    const onBundleControl = (data: { toString(): string }) => {
      if (!bundlePreparation || bundlePreparation.signal.aborted) return;
      try {
        const message = JSON.parse(data.toString()) as { type?: string; data?: { requestId?: string } };
        if (message.type !== 'abort' || (message.data?.requestId && message.data.requestId !== requestId)) return;
        bundlePreparation.abort();
        if (preparingBundle && client.readyState === 1)
          client.send(JSON.stringify({ message: 'abort', data: { successful: false }, requestId }));
      } catch {
        /* The debugger owns malformed-message handling. */
      }
    };
    if (bundlePreparation) {
      client.on('message', onBundleControl);
      client.once('close', abortBundlePreparation);
    }

    try {
      const host = getAppExecutorHostOptions();
      if (projectBundle && !(host.allowLocalProjectBundles ?? (!host.createProcessorOptions && !host.authorizeClient)))
        throw new Error('This executor does not accept local desktop project bundles.');
      if (projectBundle && !Array.isArray(projectBundle.entryDatasets))
        throw new Error(
          'Desktop bundle runs require an entry dataset snapshot. Update the Rivet app and executor together.',
        );
      const bundle = projectBundle
        ? await loadProjectBundle(projectBundle.manifestPath, {
            entry: { artifactId: projectBundle.artifactId, project },
            signal: bundlePreparation!.signal,
          })
        : undefined;
      const bundleContext = bundle?.createExecutionContext({
        artifactId: projectBundle!.artifactId,
        project,
        datasetProvider: new Rivet.InMemoryDatasetProvider(structuredClone(projectBundle!.entryDatasets)),
      });
      bundlePreparation?.signal.throwIfAborted();
      const { registry, results } = await assembleRegistry(
        bundle?.manifest.plugins ?? project.plugins ?? [],
        async (spec: PluginLoadSpec) => {
          return match(spec)
            .with({ type: 'built-in' }, async (s) => resolveBuiltInPlugin(s.id))
            .with({ type: 'uri' }, async (s) => {
              const mod = await importPluginInitializer(s.uri, s.id);
              const initialized = mod(Rivet);
              if (!initialized?.id) {
                throw new Error(`Plugin ${s.id} does not have an id`);
              }
              return initialized;
            })
            .with({ type: 'package' }, async (s) => {
              const localDataDir = getAppDataLocalPath();
              const pluginDir = join(localDataDir, `plugins/${s.package}-${s.tag}/package`);
              const packageJsonPath = join(pluginDir, 'package.json');

              try {
                await access(packageJsonPath);
              } catch (err) {
                throw new Error(`Plugin ${s.id} is not installed, could not access ${packageJsonPath}`);
              }

              const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf-8'));
              if (packageJson.name !== s.package) {
                throw new Error(`Plugin ${s.id} is not installed, found ${packageJson.name} instead of ${s.package}`);
              }

              const mainPath = join(pluginDir, packageJson.main);
              const mod = await importPluginInitializer(pathToFileURL(mainPath).href, s.id);
              const initialized = mod(Rivet);
              if (!initialized?.id) {
                throw new Error(`Plugin ${s.id} does not have an id`);
              }
              return initialized;
            })
            .exhaustive();
        },
      );

      for (const plugin of results.loaded) {
        logRuntimeInfo(`Enabled plugin ${plugin.id}.`);
      }
      for (const fail of results.failed) {
        logRuntimeError(`Failed to enable plugin ${fail.id}.`, fail.error);
      }

      const llmProfileHealthExecutionCorrelationId = normalizeLLMProfileHealthExecutionCorrelationId(
        requestedLLMProfileHealthExecutionCorrelationId,
      );
      const injectedProcessorOptions =
        (await getAppExecutorHostOptions().createProcessorOptions?.({
          graphId,
          isWebAppAction: initialWebAppStorage !== undefined,
          recordSubgraphProjectRuns: recordSubgraphProjectRuns === true,
          ...(llmProfileHealthExecutionCorrelationId == null ? {} : { llmProfileHealthExecutionCorrelationId }),
          project,
          projectPath,
          requestId,
        })) ?? {};
      const { executionEnvironment: hostExecutionEnvironment, ...hostProcessorOptions } = injectedProcessorOptions;
      const { executionEnvironment: ignoredUploadedExecutionEnvironment, ...uploadedSettings } =
        (debuggerState.settings ?? {}) as Rivet.Settings & { executionEnvironment?: unknown };
      void ignoredUploadedExecutionEnvironment;
      const codeRunner = new AppExecutorWorkerCodeRunner(
        (message) => {
          if (processorForConsole) {
            rivetDebugger.broadcast(processorForConsole, 'codeConsole', message, requestId);
          }
        },
        { executionEnvironment: hostExecutionEnvironment },
      );
      const clientScopedDebugger = createClientScopedDebugger(client);

      const webAppStorage =
        initialWebAppStorage === undefined
          ? undefined
          : Rivet.createRivetStoredValueSnapshotStore(initialWebAppStorage);
      let webAppStorageBoundaryPublished = false;
      const publishWebAppStoragePatch = webAppStorage
        ? (event: Rivet.ProcessEvents['graphFinish'] | Rivet.ProcessEvents['graphOutputsReady']) => {
            if (event.execution.parentGraphRunId != null || webAppStorageBoundaryPublished) {
              return;
            }
            webAppStorageBoundaryPublished = true;
            const storagePatch = webAppStorage.getPatch();
            if (Object.keys(storagePatch).length === 0 || !processorForConsole) {
              return;
            }
            clientScopedDebugger.broadcast(processorForConsole, 'webAppStoragePatch', { storagePatch }, requestId);
          }
        : undefined;
      const processor = createProcessor(project, {
        ...hostProcessorOptions,
        ...(bundlePreparation
          ? {
              abortSignal: hostProcessorOptions.abortSignal
                ? AbortSignal.any([hostProcessorOptions.abortSignal, bundlePreparation.signal])
                : bundlePreparation.signal,
            }
          : {}),
        graph: graphId,
        inputs,
        ...uploadedSettings,
        executionEnvironment: hostExecutionEnvironment,
        remoteDebugger: clientScopedDebugger,
        remoteDebuggerRequestId: requestId,
        captureNodeTimings: captureNodeTimings ?? false,
        evaluation,
        returnWhenGraphOutputsReady,
        registry,
        datasetProvider: bundleContext?.datasetProvider ?? getDatasetProviderForClient(client),
        codeRunner,
        editorExecutionCache: useEditorCache ? getEditorExecutionCache(client, project) : undefined,
        onGraphFinish: publishWebAppStoragePatch,
        onGraphOutputsReady: publishWebAppStoragePatch,
        onTrace: (trace) => {
          logRuntimeDebug('Graph trace', { trace });
        },
        context: contextValues,
        storedValueStore: webAppStorage?.store,
        projectPath,
        projectReferenceLoader:
          bundleContext?.projectReferenceLoader ??
          hostProcessorOptions.projectReferenceLoader ??
          new NodeProjectReferenceLoader(),
        subgraphProjectLoader: bundleContext?.subgraphProjectLoader ?? hostProcessorOptions.subgraphProjectLoader,
      });
      processorForConsole = processor.processor;

      if (runToNodeIds) {
        processor.processor.runToNodeIds = runToNodeIds;
      }

      processor.processor.setFrozenNodeOutputResolver(Rivet.createFrozenNodeOutputResolver(frozenNodeOutputs));

      for (const [nodeId, outputs] of Object.entries(preloadData ?? {})) {
        processor.processor.preloadNodeData(nodeId as Rivet.NodeId, outputs);
      }

      try {
        bundlePreparation?.signal.throwIfAborted();
        preparingBundle = false;
        observedRunOutputs = await processor.run();
      } finally {
        if (processor.processor.isRunning) {
          observedRunOutputs = await processor.processor.waitForRunCompletion().catch((error) => {
            observedRunFailure = error;
            return undefined;
          });
        }
      }
    } catch (err) {
      observedRunFailure = err;
      if (bundlePreparation?.signal.aborted) return;
      logRuntimeError(`Graph ${graphId} failed.`, err, { requestId });
      sendGraphRunError(client, requestId, err);
    } finally {
      client.off('message', onBundleControl);
      try {
        await getAppExecutorHostOptions().onRunSettled?.({
          requestId,
          state: processorForConsole?.isRunning
            ? 'unknown'
            : observedRunFailure
              ? 'failed'
              : getGraphOutputStatus(observedRunOutputs ?? {}),
          durationMs: performance.now() - observedRunStartedAt,
          cost: processorForConsole?.getRunCostSnapshot(),
        });
      } catch {
        logRuntimeWarn('Hosted recording outcome could not be confirmed.', { requestId });
      }
      client.off('close', abortBundlePreparation);
      try {
        if (processorForConsole) {
          rivetDebugger.detach(processorForConsole);
          untrackClientProcessor(processorForConsole);
        }
      } catch (error) {
        if (retirement) editorAcceptedWork.fail(getError(error));
        throw error;
      } finally {
        try {
          releaseMigrationLease();
        } finally {
          releaseSession?.();
        }
      }
    }
  },
});

process.on('SIGTERM', () => {
  editorAcceptedWork.beginDrain();
  // A native rolling update sends SIGTERM without a prior retirement command.
  // Idle editors can discover the replacement. Retained runs keep their owner.
  resumableSessions?.beginRetirement();
  rivetDebugger.webSocketServer.close();
  void shutdownSharedAppExecutorCodeWorkerPool();
  void editorAcceptedWork
    .drain()
    .then(() => getAppExecutorHostOptions().onShutdown?.())
    .catch(() => {
      logRuntimeWarn('Optional host shutdown work did not settle.');
    });
});

async function announceExecutorReady() {
  await sharedCodeWorkerPoolReady;
  if (!editorAcceptedWork.isAccepting) return;
  executorWebSocketReady = true;
  if (process.env.RIVET_RUNTIME_PROCESS_ROLE === 'executor') {
    process.send?.({ type: 'rivet-executor-ready' });
  }
  logRuntimeInfo(executorReadyMessage);
}

if (retirement) {
  process.on('message', (message: unknown) => {
    if (!message || typeof message !== 'object') return;
    const request = message as {
      type?: string;
      protocol?: unknown;
      operationId?: unknown;
      incarnation?: unknown;
      nonce?: unknown;
    };
    if (!['rivet-retire', 'rivet-retirement-query'].includes(request.type ?? '')) return;
    if (request.protocol !== 1 || request.incarnation !== retirement.incarnation) return;
    try {
      if (request.type === 'rivet-retire') retirement.begin(request.operationId, request.incarnation);
      process.send?.({ type: 'rivet-retirement-status', nonce: request.nonce, ...retirement.snapshot() });
    } catch {
      /* Malformed or conflicting commands cannot replace the retirement owner. */
    }
  });
}

if (rivetDebugger.webSocketServer.address()) {
  void announceExecutorReady();
} else {
  rivetDebugger.webSocketServer.once('listening', () => {
    void announceExecutorReady();
  });
}
