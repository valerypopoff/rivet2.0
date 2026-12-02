import type { ExecutionSession, ExecutionSessionResult } from '../routes/workflows/execution-session.js';
import { attachRivetWebAppActionErrorResponseTrace } from '@valerypopoff/rivet2-node';
import { startExecutionEvidence, completeRunEvidence } from '../routes/workflows/execution-evidence-owner.js';
import { deferEvidenceWork } from '../routes/workflows/recording-evidence-work.js';
import { reportRecordingFailure } from '../routes/workflows/recording-diagnostics.js';
import type { RecordingUnavailableReason } from '@valerypopoff/rivet-studio-server-shared/workflow-run-evidence.js';
import type { ExecutionDefinition, ExecutionInput, ExecutionMessage, ExecutionResult } from './protocol.js';
import { restoreExecutionFailure } from './protocol.js';
import type { HostedRunServices } from './run-services.js';
import type { ExecutionReservation, SettledExecution, ExecutionObserver } from './supervisor.js';

export type IsolatedSessionResult = ExecutionSessionResult & Pick<ExecutionResult, 'evaluation' | 'interactiveInput'>;

/** Shared terminal/evidence handling. The caller owns the reservation so a
 * durable job may retain capacity across sequential target/evaluator roots. */
export async function runIsolatedSession(input: {
  reservation: ExecutionReservation;
  definition: ExecutionDefinition;
  request: ExecutionInput;
  runtime: HostedRunServices;
  options: ConstructorParameters<typeof ExecutionSession>[1];
  signal?: AbortSignal;
  foreground?: (response: Extract<ExecutionMessage, { type: 'foreground' }>) => void;
  observe?: (outcome: SettledExecution) => void;
  debugger?: ExecutionObserver;
}): Promise<IsolatedSessionResult> {
  const began = performance.now();
  const result: IsolatedSessionResult = {
    invoked: false,
    createdAt: new Date().toISOString(),
    recorder: null,
    status: 'succeeded',
    durationMs: 0,
  };
  const evidence = startExecutionEvidence(
    input.options.recording ? input.options.evidence : undefined,
    input.options.beginEvidence,
    result.createdAt,
  );
  result.evidenceHandle = evidence?.handle;
  let settled = false;
  let unavailableReason: RecordingUnavailableReason | undefined;
  try {
    input.signal?.throwIfAborted();
    result.invoked = true;
    const outcome = await input.reservation.run(
      input.definition,
      input.request,
      input.runtime,
      input.foreground,
      input.signal,
      input.debugger,
    );
    settled = true;
    result.invoked = outcome.invoked;
    result.status = outcome.status;
    result.rootRunCompletion = outcome.rootRunCompletion;
    if (
      outcome.rootRunCompletion &&
      outcome.rootRunCompletion.execution.projectId === input.definition.project.metadata.id
    ) {
      try {
        input.runtime.onRootRunCompleted?.(outcome.rootRunCompletion);
      } catch {
        /* Analytics never changes execution. */
      }
    }
    result.cost = outcome.cost;
    result.evaluation = outcome.evaluation;
    result.interactiveInput = outcome.interactiveInput;
    if (outcome.failure) {
      const error = attachRivetWebAppActionErrorResponseTrace(
        restoreExecutionFailure(outcome.failure),
        outcome.responseTrace,
      ) as Error;
      result.failure = { error };
      result.errorMessage = error.message;
    }
    if (outcome.captureError)
      reportRecordingFailure(restoreExecutionFailure(outcome.captureError), {
        projectId: input.definition.project.metadata.id,
        phase: 'serialization',
      });
    result.encodedRecording = outcome.recordingCapture;
    if (input.observe) {
      try {
        input.observe(outcome);
      } catch {
        /* Diagnostics cannot change results or transferred capture custody. */
      }
    }
    if (input.options.recording && !result.encodedRecording)
      unavailableReason =
        outcome.captureError?.code === 'recording_capacity_exceeded'
          ? 'capacity'
          : outcome.captureError
            ? 'serialization_failed'
            : 'capture_incomplete';
  } catch (error) {
    result.status = 'failed';
    result.failure = { error };
    result.errorMessage = error instanceof Error ? error.message : String(error);
  } finally {
    result.durationMs = performance.now() - began;
    if (evidence)
      result.evidenceCompletion = deferEvidenceWork(() =>
        completeRunEvidence(
          evidence,
          {
            state: settled ? result.status : 'unknown',
            durationMs: result.durationMs,
            cost: result.cost,
          },
          input.options.evidence?.executionIdentity?.correlationId,
          unavailableReason,
        ),
      );
  }
  return result;
}
