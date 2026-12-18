import {
  assertRivetWebAppActionBindings,
  createDebuggerProcessorProxy,
  decodeDebuggerTransportSentinels,
  resolveRivetWebAppActionContext,
  type Project,
  type PreparedRivetWebAppAction,
  type RivetWebAppActionController,
  type RivetWebAppActionResult,
  type RunRivetWebAppActionOptions,
  type ProcessEvents,
  type NodeCreateProcessorOptions,
} from '@valerypopoff/rivet2-node';
import type { ExecutionReservation, ExecutionObserver } from './supervisor.js';
import { runIsolatedSession, type IsolatedSessionResult } from './session.js';
import { IsolatedDebugger } from './debugger.js';
import type { HostedRunServices } from './run-services.js';

export type PreparedIsolatedWebAppAction = PreparedRivetWebAppAction<RivetWebAppActionController> & {
  snapshot(): IsolatedSessionResult | undefined;
  recording: boolean;
};

export async function runIsolatedWebAppHttp(input: Parameters<typeof runIsolatedSession>[0]) {
  const cancel = new AbortController();
  const signal = input.signal ? AbortSignal.any([input.signal, cancel.signal]) : cancel.signal;
  const observer = input.runtime.remoteDebugger
    ? new IsolatedDebugger(input.runtime.remoteDebugger, () => cancel.abort())
    : undefined;
  let response: { json: string | undefined; durationMs: number } | undefined;
  try {
    const result = await runIsolatedSession({
      ...input,
      signal,
      debugger: observer,
      foreground(value) {
        response = value;
      },
    });
    return { ...result, response };
  } finally {
    observer?.settled();
  }
}

/** Gateway leases, authorization and browser-storage RPC stay in their existing
 * owner. This adapter owns only the prepared root and its capture handoff. */
export async function prepareIsolatedWebAppAction(input: {
  reservation: ExecutionReservation;
  project: Project;
  projectPath: string;
  definitionKey: string;
  correlationId: string;
  options: RunRivetWebAppActionOptions;
  readRecording(): { recording: boolean; options: { includeTrace?: boolean; includePartialOutputs?: boolean } };
}): Promise<PreparedIsolatedWebAppAction> {
  const { reservation, options } = input;
  try {
    const context = resolveRivetWebAppActionContext(options);
    assertRivetWebAppActionBindings(input.project, context);
    const runtime = ((typeof options.createProcessorOptions === 'function'
      ? await options.createProcessorOptions(context)
      : options.createProcessorOptions) ?? {}) as NodeCreateProcessorOptions;
    const correlationId = runtime.llmProfileHealthExecutionCorrelationId ?? input.correlationId;
    const policy = input.readRecording();
    const services: HostedRunServices = {
      ...runtime,
      callParent: options.callParent,
      storedValueStore: runtime.storedValueStore ?? options.storedValueStore,
      knowledgeStores: runtime.knowledgeStores ?? options.knowledgeStores,
      llmProfileHealthStore: runtime.llmProfileHealthStore ?? options.llmProfileHealthStore,
    };
    const cancel = new AbortController();
    const upstream = runtime.abortSignal ?? context.request.signal;
    const signal = AbortSignal.any([upstream, cancel.signal]);
    signal.throwIfAborted();
    let started = false,
      closed = false,
      running = false;
    let snapshot: IsolatedSessionResult | undefined;
    let finish!: () => void;
    const completion = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const controls = createDebuggerProcessorProxy({
      id: correlationId,
      async abort() {
        cancel.abort();
        await completion;
      },
      pause() {},
      resume() {},
      userInput() {},
      preloadNodeData() {},
    });
    const debuggerObserver = runtime.remoteDebugger
      ? new IsolatedDebugger(runtime.remoteDebugger, () => cancel.abort())
      : undefined;
    const observer: ExecutionObserver = {
      debugger: !!debuggerObserver,
      progress: true,
      ready: (send) => debuggerObserver?.ready(send),
      event(json, prompt) {
        debuggerObserver?.event(json, prompt);
        try {
          const event = decodeDebuggerTransportSentinels(JSON.parse(json)) as { message: string; data: unknown };
          if (event.message === 'progress')
            void controls.emit('progress', event.data as ProcessEvents['progress']).catch(() => {});
        } catch {
          /* Progress is observational. */
        }
      },
      settled() {
        debuggerObserver?.settled();
      },
    };
    const settle = () => {
      running = false;
      observer.settled();
      finish();
      void controls.settled().catch(() => {});
    };
    return {
      context,
      recording: policy.recording,
      processor: {
        on: controls.processor.on,
        abort: controls.processor.abort,
        get isRunning() {
          return running;
        },
        async waitForRunCompletion() {
          await completion;
          if (snapshot?.failure) throw snapshot.failure.error;
          return {};
        },
        getRunCostSnapshot: () => snapshot?.cost ?? { status: 'unknown', knownCostUsd: null },
      },
      snapshot: () => snapshot,
      dispose() {
        if (started || closed) return;
        closed = true;
        reservation.dispose();
        settle();
      },
      async run() {
        if (started || closed) throw new Error('This prepared web-app action cannot be run again.');
        started = true;
        running = true;
        let resolve!: (value: RivetWebAppActionResult) => void, reject!: (error: unknown) => void;
        let foreground = false;
        const response = new Promise<RivetWebAppActionResult>((done, failed) => {
          resolve = done;
          reject = failed;
        });
        // The returned foreground Promise does not own background execution.
        // Completion and the slot remain held through accepted work and capture.
        void runIsolatedSession({
          reservation,
          definition: { key: input.definitionKey, project: input.project, projectPath: input.projectPath },
          request: {
            purpose: 'web-app',
            action: {
              componentId: options.componentId,
              uiGraph: options.uiGraph,
              revisionKey: options.revisionKey,
              requestRevisionKey: options.requestRevisionKey,
              state: options.state,
              storage: options.storage,
              overrideInputs: runtime.inputs !== undefined,
            },
            inputs: runtime.inputs ?? {},
            context: runtime.context ?? {},
            environment: runtime.executionEnvironment,
            recording: policy.recording,
            recordingOptions: {
              includeTrace: policy.options.includeTrace,
              includePartialOutputs: policy.options.includePartialOutputs,
            },
            correlationId,
            requestStartedNs: process.hrtime.bigint(),
          },
          runtime: services,
          signal,
          options: { recording: policy.recording },
          debugger: observer,
          foreground(value) {
            foreground = true;
            try {
              resolve(JSON.parse(value.json!) as RivetWebAppActionResult);
            } catch (error) {
              reject(error);
            }
          },
        })
          .then((outcome) => {
            snapshot = outcome;
            if (!foreground) reject(outcome.failure?.error ?? new Error('Web-app action returned no result.'));
          }, reject)
          .finally(() => {
            reservation.dispose();
            settle();
          });
        return response;
      },
    };
  } catch (error) {
    reservation.dispose();
    throw error;
  }
}
