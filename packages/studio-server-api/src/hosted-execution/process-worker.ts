import {
  createProcessor,
  prepareRivetWebAppAction,
  createRivetStoredValueSnapshotStore,
  getRivetWebAppActionErrorResponseTrace,
  createDebuggerProcessorAttachments,
  stringifyDebuggerMessage,
  type RivetWebAppActionResult,
  type NodeCreateProcessorOptions,
  type SubgraphProjectRun,
  type ExecutionRecorder,
} from '@valerypopoff/rivet2-node';
import { ExecutionSession } from '../routes/workflows/execution-session.js';
import { webAppHttpResult } from '../routes/workflows/web-app-http-result.js';
import { recordingMemory } from '../routes/workflows/recording-memory.js';
import { encodeWorkflowResponse, withWorkflowDuration } from '../routes/workflows/workflow-response.js';
import { getWorkflowRecordingCreatedAt } from '../../../studio-server-shared/workflow-recording-time.js';
import {
  ManagedCodeRunner,
  createManagedCodeRunnerTelemetry,
  getManagedCodeRunnerTelemetrySnapshot,
} from '../runtime-libraries/managed-code-runtime.js';
import { childRuntimeServices, type ServiceCall } from './child-services.js';
import { ChildCaptureCredits } from './capture-credits.js';
import type * as EvaluationRuntime from '@valerypopoff/rivet2-evaluations';
import { ExecutionMessageSender } from './message-sender.js';
import { Socket } from 'node:net';
import { ExecutionFrameReader, writeExecutionFrame } from './frame-stream.js';
import {
  decodeExecutionMessage,
  encodeExecutionMessage,
  executionFailure,
  restoreExecutionFailure,
  type ExecutionDefinition,
  type ExecutionMessage,
  type ExecutionRequest,
  type ExecutionResult,
  type ExecutionProfile,
  type ChildRecordingTransfer,
  type RootCaptureTurn,
} from './protocol.js';

if (!process.send) throw new Error('An execution worker requires its parent IPC channel.');
const definitions = new Map<string, { value: ExecutionDefinition; bytes: number }>();
const cacheLimit = 8 * 1024 * 1024;
let cacheBytes = 0;
let uncachedDefinition: ExecutionDefinition | undefined;
type Active = {
  id: number;
  controller: AbortController;
  calls: Map<
    number,
    {
      resolve(value: unknown): void;
      reject(error: Error): void;
    }
  >;
  work: Set<Promise<unknown>>;
  open: boolean;
  nextCall: number;
  processor?: ReturnType<typeof createProcessor>['processor'];
  prompts: Map<number, (answers: unknown) => void>;
};
let active: Active | undefined;
const creditFd = Number(process.env.RIVET_CAPTURE_CREDIT_FD);
if (creditFd !== 4) throw new Error('Execution capture credits are not configured.');
const credits = new ChildCaptureCredits(creditFd, () => active?.id);
recordingMemory.setExternalBudget((bytes, captures) => credits.resize(bytes, captures));
if (process.env.RIVET_EXECUTION_FRAME_FD !== '5') throw new Error('Execution frame transport is not configured.');
const messagePort = new Socket({ fd: 5, readable: true, writable: true });

const sender = new ExecutionMessageSender(
  (bytes, done) => {
    writeExecutionFrame(messagePort, bytes, done);
  },
  () => process.exit(1),
);
function send(message: ExecutionMessage) {
  if (!process.connected) throw new Error('Execution owner disconnected.');
  sender.send(message);
}
function fatal(error: unknown) {
  try {
    send({ type: 'fatal', error: executionFailure(error) });
  } finally {
    process.exitCode = 1;
    process.disconnect();
  }
}
process.once('disconnect', () => {
  sender.close();
  process.exit(1);
});

async function run(
  definition: ExecutionDefinition,
  request: ExecutionRequest,
  owner: Active,
): Promise<ExecutionResult> {
  const began = request.profile ? performance.now() : 0;
  const profile: ExecutionProfile | undefined = request.profile
    ? { setupMs: 0, foregroundMs: 0, executionMs: 0, responseEncodingMs: 0, captureMs: 0, calls: {} }
    : undefined;
  const call: ServiceCall = <T>(method: string, args: unknown[]) => {
    if (!owner.open) return Promise.reject(new Error('Execution service capabilities are closed.'));
    if (owner.calls.size >= 1024) return Promise.reject(new Error('Execution service capacity is exhausted.'));
    const started = profile ? performance.now() : 0;
    const work = new Promise<T>((resolve, reject) => {
      const callId = ++owner.nextCall;
      owner.calls.set(callId, { resolve: (value) => resolve(value as T), reject });
      try {
        send({ type: 'call', id: owner.id, callId, method, args });
      } catch (error) {
        owner.calls.delete(callId);
        reject(error);
      }
    });
    owner.work.add(work);
    void work.then(
      () => owner.work.delete(work),
      () => owner.work.delete(work),
    );
    if (profile) {
      const recorded = () => {
        const metric = (profile.calls[method] ??= { count: 0, durationMs: 0 });
        metric.count++;
        metric.durationMs += performance.now() - started;
      };
      void work.then(recorded, recorded);
    }
    return work;
  };
  const transferCapture = async <T>(recorder: ExecutionRecorder, work: (turn: string) => Promise<T>): Promise<T> => {
    let turn: string | undefined;
    try {
      turn = await call<string>('capture.begin', []);
      return await work(turn);
    } finally {
      recordingMemory.discard(recorder);
      if (turn) await call('capture.end', [turn]);
    }
  };
  const services = childRuntimeServices(call, request.capabilities);
  const browserStorage =
    request.httpAction?.browserStorage === undefined
      ? undefined
      : createRivetStoredValueSnapshotStore(request.httpAction.browserStorage);
  const telemetry = request.telemetry ? createManagedCodeRunnerTelemetry() : undefined;
  const readTelemetry = () => (telemetry ? getManagedCodeRunnerTelemetrySnapshot(telemetry) : undefined);
  const recorderOptions = { ...request.recordingOptions, createCapturePolicy: recordingMemory.createCapturePolicy };
  const runtime: NodeCreateProcessorOptions = {
    ...services,
    ...(request.action || request.httpAction
      ? { allowUserInput: request.observe ? () => call<boolean>('webApp.canPrompt', []) : false }
      : {}),
    ...(browserStorage ? { storedValueStore: browserStorage.store } : {}),
    executionEnvironment: request.environment,
    abortSignal: owner.controller.signal,
    codeRunner: new ManagedCodeRunner('', {
      executionEnvironment: request.environment,
      telemetry,
      prepareRuntimeLibraries: () => call('runtime.prepare', []),
    }),
    projectPath: definition.projectPath,
    graph: request.graph,
    evaluation: request.evaluation,
    inputs: request.inputs,
    context: request.context,
    returnWhenGraphOutputsReady: true,
    captureNodeTimings: request.observe ? true : undefined,
    llmProfileHealthExecutionCorrelationId: request.correlationId,
    ...(request.capabilities.childRecording
      ? {
          subgraphRecordingOptions: {
            ...request.capabilities.childRecording,
            createCapturePolicy: recordingMemory.createCapturePolicy,
          },
          async onSubgraphProjectRun(subrun: SubgraphProjectRun) {
            await transferCapture(subrun.recorder, async (turnId) => {
              const { recorder, resolved, ...rest } = subrun;
              const { datasetProvider: _provider, ...snapshot } = resolved;
              const recording = recordingMemory.serialize(recorder, [snapshot]);
              if (request.capabilities.childRecording?.encoded) {
                const createdAt = rest.createdAt ?? getWorkflowRecordingCreatedAt(recorder.events);
                const captureId = await call<string>('capture.reserve', [recording.length, createdAt]);
                const { projectContents, datasetsContents, sourceProjectPath, revisionKey } = resolved;
                // Acknowledged custody includes metadata, so subsequent Code
                // cannot strand it in this process if its event loop blocks.
                await call('capture.accept', [
                  captureId,
                  recording,
                  {
                    turnId,
                    run: {
                      ...rest,
                      createdAt,
                      recordingId: String(recorder.recordingId),
                      resolved: { projectContents, datasetsContents, sourceProjectPath, revisionKey },
                    },
                  } satisfies ChildRecordingTransfer,
                ]);
              } else await call('subgraph.record', [{ ...rest, resolved: snapshot, recording }]);
            });
          },
        }
      : {}),
  };
  let actionResult: RivetWebAppActionResult | undefined;
  const action = request.action
    ? await prepareRivetWebAppAction(definition.project, {
        ...request.action,
        createProcessorOptions: { ...runtime, inputs: request.action.overrideInputs ? runtime.inputs : undefined },
      })
    : undefined;
  const processor = action
    ? {
        processor: action.processor,
        async run() {
          actionResult = await action.run();
          return actionResult.outputs;
        },
        dispose: () => action.dispose(),
      }
    : createProcessor(definition.project, runtime);
  owner.processor = processor.processor;
  let nextPrompt = 0;
  const observations = request.observe
    ? createDebuggerProcessorAttachments({
        throttlePartialOutputs: 100,
        emitError: () => {},
        broadcast(_processor, message, data) {
          let prompt: number | undefined;
          if (
            message === 'userInput' &&
            data &&
            typeof data === 'object' &&
            'callback' in data &&
            typeof data.callback === 'function'
          ) {
            prompt = ++nextPrompt;
            owner.prompts.set(prompt, data.callback as (answers: unknown) => void);
          }
          const json = stringifyDebuggerMessage({ message, data }, { emit: async () => {} });
          try {
            if (json) send({ type: 'debug-event', id: owner.id, json, ...(prompt ? { prompt } : {}) });
            else if (prompt) owner.controller.abort(new Error('Interactive prompt could not be delivered.'));
          } catch {
            if (prompt) owner.controller.abort(new Error('Interactive prompt could not be delivered.'));
          }
        },
      })
    : undefined;
  observations?.attach(processor.processor);
  if (request.progress && !request.observe)
    processor.processor.on('progress', (data) => {
      try {
        const json = stringifyDebuggerMessage({ message: 'progress', data }, { emit: async () => {} });
        if (json) send({ type: 'debug-event', id: owner.id, json });
      } catch {
        /* Progress transport cannot change a run outcome. */
      }
    });
  const evaluation: typeof EvaluationRuntime | undefined =
    request.purpose === 'evaluation' ? await import('@valerypopoff/rivet2-evaluations') : undefined;
  const captured = evaluation?.createEvaluationEventCollector('full');
  if (captured) {
    processor.processor.on('llmCallFinished', captured.llmCallFinished);
    processor.processor.on('llmProfileAttempt', captured.llmProfileAttempt);
    processor.processor.on('toolCallFinished', captured.toolCallFinished);
  }
  let interactiveInput = false;
  if (request.purpose === 'scheduled')
    processor.processor.on('userInput', () => {
      interactiveInput = true;
      owner.controller.abort(new Error('Interactive input is not supported for scheduled runs.'));
    });
  const session = new ExecutionSession(processor, { recording: request.recording, recorderOptions });
  const executionBegan = profile ? performance.now() : 0;
  if (profile) profile.setupMs = executionBegan - began;
  const snapshot = await session.run((outputs, graphSettled) => {
    if (request.httpAction) {
      actionResult = webAppHttpResult(request.httpAction, outputs, browserStorage?.getPatch() ?? {});
      return;
    }
    const elapsed = process.hrtime.bigint() - request.requestStartedNs;
    if (elapsed < 0n) throw new Error('Execution clock is not compatible with its owner.');
    const durationMs = Math.max(0, Math.round(Number(elapsed) / 1e6));
    const encodingBegan = profile ? performance.now() : 0;
    // Durable callers consume the terminal result. They never JSON-encode an
    // otherwise unused graph output (cycles/BigInts are valid in schedules).
    const json = actionResult
      ? JSON.stringify({
          // The socket contract exposes state/storage/trace, not arbitrary graph
          // values. Retain only the output marker used by recording status.
          outputs:
            outputs.output?.type === 'control-flow-excluded' ? { output: { type: 'control-flow-excluded' } } : {},
          statePatch: actionResult.statePatch,
          storagePatch: actionResult.storagePatch,
          ...(actionResult.responseTrace ? { responseTrace: actionResult.responseTrace } : {}),
        })
      : request.purpose
        ? undefined
        : encodeWorkflowResponse(outputs, durationMs);
    if (profile) {
      profile.responseEncodingMs = performance.now() - encodingBegan;
      profile.foregroundMs = performance.now() - began;
    }
    send({
      type: 'foreground',
      id: owner.id,
      graphSettled,
      json,
      durationMs,
      telemetry: readTelemetry(),
    });
  });
  if (request.httpAction && actionResult) {
    try {
      const durationMs = Math.max(0, Math.round(Number(process.hrtime.bigint() - request.requestStartedNs) / 1e6));
      send({
        type: 'foreground',
        id: owner.id,
        json: JSON.stringify(withWorkflowDuration(actionResult, durationMs)),
        durationMs,
        telemetry: readTelemetry(),
      });
    } catch (error) {
      snapshot.failure = { error };
    }
  }
  const captureBegan = profile ? performance.now() : 0;
  if (profile) profile.executionMs = captureBegan - executionBegan;
  const result: ExecutionResult = {
    ...(snapshot.rootRunCompletion ? { rootRunCompletion: snapshot.rootRunCompletion } : {}),
    invoked: snapshot.invoked,
    createdAt: snapshot.createdAt,
    durationMs: snapshot.durationMs,
    status: snapshot.status,
    cost: snapshot.cost,
    ...(snapshot.failure ? { failure: executionFailure(snapshot.failure.error) } : {}),
    ...(snapshot.failure ? { responseTrace: getRivetWebAppActionErrorResponseTrace(snapshot.failure.error) } : {}),
    telemetry: readTelemetry(),
    ...(profile ? { profile } : {}),
    ...(interactiveInput ? { interactiveInput } : {}),
  };
  if (captured && evaluation) {
    captured.metrics.durationMs = snapshot.durationMs;
    const value = { outputs: {}, metrics: captured.metrics, providerAttempts: captured.providerAttempts };
    result.evaluation = value;
    if (!result.failure)
      try {
        const validate: (value: unknown, label: string) => void = evaluation.assertPortableJson;
        value.outputs = Object.fromEntries(
          Object.entries(snapshot.outputs!).map(([key, output]) => {
            validate(output.value, `graph output ${key}`);
            return [key, output.value];
          }),
        );
      } catch (error) {
        result.failure = executionFailure(error);
        result.status = 'failed';
      }
  }
  try {
    if (snapshot.recorder) {
      let turn: RootCaptureTurn | undefined;
      try {
        turn = await call<RootCaptureTurn>('capture.begin', [snapshot.createdAt]);
        const serialized = recordingMemory.serialize(snapshot.recorder);
        const id =
          turn.characters && serialized.length <= turn.characters
            ? turn.turnId
            : await call<string>('capture.reserve', [serialized.length, snapshot.createdAt, turn.turnId]);
        await call('capture.accept', [id, serialized]);
        result.recordingId = id;
      } finally {
        recordingMemory.discard(snapshot.recorder);
        // Terminal settlement releases the turn. If outstanding service
        // calls may themselves need it, release it before waiting for them.
        if (turn && owner.work.size) await call('capture.end', [turn.turnId]);
      }
    }
  } catch (error) {
    result.captureError = executionFailure(error);
  } finally {
    if (profile) profile.captureMs = performance.now() - captureBegan;
    observations?.detach(processor.processor);
    owner.prompts.clear();
  }
  return result;
}

const frames = new ExecutionFrameReader(
  messagePort,
  (raw) => {
    let message: ExecutionMessage;
    try {
      message = decodeExecutionMessage(raw);
    } catch (error) {
      fatal(error);
      return;
    }
    if (message.type === 'close') {
      process.exit(active ? 1 : 0);
      return;
    }
    if (message.type === 'reply') {
      if (active?.id !== message.id) return;
      const pending = active.calls.get(message.callId);
      if (!pending) return;
      active.calls.delete(message.callId);
      if (message.error) pending.reject(restoreExecutionFailure(message.error));
      else pending.resolve(message.value);
      return;
    }
    if (message.type === 'debug-control') {
      const owner = active;
      if (!owner || owner.id !== message.id || !owner.open || !owner.processor) return;
      const processor = owner.processor;
      const [first, second] = message.args;
      try {
        if (message.control === 'pause') processor.pause();
        else if (message.control === 'resume') processor.resume();
        else if (message.control === 'input' && typeof first === 'number') {
          const callback = owner.prompts.get(first);
          owner.prompts.delete(first);
          callback?.(second);
        } else if (message.control === 'input' && typeof first === 'string') {
          processor.userInput(
            first as Parameters<typeof processor.userInput>[0],
            second as Parameters<typeof processor.userInput>[1],
          );
        } else if (message.control === 'preload' && typeof first === 'string' && second && typeof second === 'object') {
          processor.preloadNodeData(
            first as Parameters<typeof processor.preloadNodeData>[0],
            second as Parameters<typeof processor.preloadNodeData>[1],
          );
        }
      } catch {
        // Invalid debugger data is a control error, not an execution failure.
        // Keep the same boundary as the direct debugger's message handler.
        console.warn('[hosted-execution] Invalid debugger control was rejected.');
      }
      return;
    }
    if (message.type === 'abort') {
      if (active?.id === message.id) active.controller.abort();
      return;
    }
    if (message.type === 'define') {
      if (active || typeof message.definition?.key !== 'string') {
        fatal(new Error('Invalid definition admission.'));
        return;
      }
      const bytes = (raw as Buffer).byteLength;
      const evicted: string[] = [];
      const old = definitions.get(message.definition.key);
      if (old) cacheBytes -= old.bytes;
      definitions.delete(message.definition.key);
      while (cacheBytes + bytes > cacheLimit && definitions.size) {
        const key = definitions.keys().next().value!;
        cacheBytes -= definitions.get(key)!.bytes;
        definitions.delete(key);
        evicted.push(key);
      }
      const cached = bytes <= cacheLimit;
      if (cached) {
        definitions.set(message.definition.key, { value: message.definition, bytes });
        cacheBytes += bytes;
      } else uncachedDefinition = message.definition;
      send({ type: 'defined', id: message.id, key: message.definition.key, cached, evicted });
      return;
    }
    if (message.type !== 'start' || active || !Number.isSafeInteger(message.id)) {
      fatal(new Error('Invalid execution admission.'));
      return;
    }
    const definition =
      definitions.get(message.request.definition)?.value ??
      (uncachedDefinition?.key === message.request.definition ? uncachedDefinition : undefined);
    uncachedDefinition = undefined;
    if (!definition) {
      fatal(new Error('Execution definition is unavailable.'));
      return;
    }
    const owner: Active = {
      id: message.id,
      controller: new AbortController(),
      calls: new Map(),
      work: new Set(),
      open: true,
      nextCall: 0,
      prompts: new Map(),
    };
    active = owner;
    void run(definition, message.request, owner)
      .then(async (result) => {
        owner.open = false;
        // Fence new callbacks, but preserve every accepted operation through its
        // actual settlement even if authored code did not await its Promise.
        await Promise.allSettled([...owner.work]);
        active = undefined;
        send({ type: 'result', id: owner.id, result });
      })
      .catch(fatal);
  },
  fatal,
);
process.once('exit', () => frames.close());
process.send(encodeExecutionMessage({ type: 'ready', nowNs: process.hrtime.bigint() }), (error) => {
  if (error) fatal(error);
});
