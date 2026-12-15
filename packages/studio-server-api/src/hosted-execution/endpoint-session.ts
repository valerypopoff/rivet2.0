import { randomUUID } from 'node:crypto';
import type { WorkflowEndpointSessionFactory } from '../routes/workflows/execution.js';
import { createServingRuntimeOptions } from '../routes/workflows/hosted-processor.js';
import type { ExecutionProfile } from './protocol.js';
import type { HostedExecutionSupervisor } from './supervisor.js';
import { runIsolatedSession } from './session.js';
import { IsolatedDebugger } from './debugger.js';

export type EndpointProfile = {
  runtimeMs: number;
  foregroundRoundTripMs: number;
  supervisorMs: number;
  child: ExecutionProfile;
};

/** Selected by server composition, never by request data. */
export function createIsolatedEndpointSession(
  supervisor: HostedExecutionSupervisor,
  onProfile?: (profile: EndpointProfile) => void,
): WorkflowEndpointSessionFactory {
  return async (input, readOptions) => {
    const cancellation = new AbortController();
    const signal = input.abortSignal ? AbortSignal.any([input.abortSignal, cancellation.signal]) : cancellation.signal;
    const preparationBegan = onProfile ? performance.now() : 0;
    const reservation = supervisor.reserve();
    let runtime: Awaited<ReturnType<typeof createServingRuntimeOptions>>;
    let options: ReturnType<typeof readOptions>;
    let debuggerObserver: IsolatedDebugger | undefined;
    try {
      input.abortSignal?.throwIfAborted();
      runtime = await createServingRuntimeOptions({
        ...input,
        workflowEventSource: input.executionScope === 'published' ? 'published-endpoint' : 'editor-server',
      });
      input.abortSignal?.throwIfAborted();
      options = readOptions();
      debuggerObserver = input.remoteDebugger
        ? new IsolatedDebugger(input.remoteDebugger, () => cancellation.abort())
        : undefined;
    } catch (error) {
      reservation.dispose();
      throw error;
    }
    const runtimeMs = onProfile ? performance.now() - preparationBegan : 0;
    let started = false;
    return {
      async runEncoded(onForeground) {
        if (started) throw new Error('An execution session can run only once.');
        started = true;
        const dispatchedAt = onProfile ? performance.now() : 0;
        let foregroundRoundTripMs = 0;
        try {
          return await runIsolatedSession({
            reservation,
            definition: {
              key: input.definitionKey ?? randomUUID(),
              project: input.project,
              projectPath: input.projectPath,
            },
            request: {
              inputs: input.inputs,
              context: input.context,
              environment: runtime.executionEnvironment,
              recording: options.recording,
              recordingOptions: {
                includePartialOutputs: options.recorderOptions?.includePartialOutputs,
                includeTrace: options.recorderOptions?.includeTrace,
              },
              correlationId: input.correlationId,
              requestStartedNs: input.requestStartedNs ?? process.hrtime.bigint(),
              telemetry: !!input.telemetry,
              ...(onProfile ? { profile: true } : {}),
            },
            runtime,
            options,
            signal,
            debugger: debuggerObserver,
            foreground(response, releaseAdmission) {
              if (onProfile) foregroundRoundTripMs = performance.now() - dispatchedAt;
              if (input.telemetry && response.telemetry) Object.assign(input.telemetry, response.telemetry);
              onForeground(response, releaseAdmission);
            },
            observe(outcome) {
              if (input.telemetry && outcome.telemetry) Object.assign(input.telemetry, outcome.telemetry);
              if (onProfile && outcome.profile)
                onProfile({
                  runtimeMs,
                  foregroundRoundTripMs,
                  supervisorMs: performance.now() - dispatchedAt,
                  child: outcome.profile,
                });
            },
          });
        } finally {
          reservation.dispose();
          debuggerObserver?.settled();
        }
      },
    };
  };
}
