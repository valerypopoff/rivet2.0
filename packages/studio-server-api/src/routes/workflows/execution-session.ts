import { performance } from 'node:perf_hooks';
import {
  ExecutionRecorder,
  getGraphOutputStatus,
  type NodeCreatedProcessor,
  type DataValue,
  type RootRunCompletion,
} from '@valerypopoff/rivet2-node';
import type {
  RunEvidenceHandle,
  RunEvidenceInput,
} from '@valerypopoff/rivet-studio-server-shared/workflow-run-evidence.js';
import {
  completeRunEvidence,
  startExecutionEvidence,
  type BeginExecutionEvidence,
  type ExecutionEvidenceOwner,
} from './execution-evidence-owner.js';
import { reportRecordingFailure } from './recording-diagnostics.js';
import { recordingMemory, type EncodedRecordingCapture } from './recording-memory.js';
type ExecutionRunCost = ReturnType<NodeCreatedProcessor['processor']['getRunCostSnapshot']>;
export type ExecutionSessionProcessor = Pick<NodeCreatedProcessor, 'processor' | 'run' | 'dispose'>;

export type ExecutionSessionResult = {
  rootRunCompletion?: RootRunCompletion;
  invoked: boolean;
  evidenceHandle?: RunEvidenceHandle;
  evidenceCompletion?: Promise<void>;
  createdAt: string;
  recorder: ExecutionRecorder | null;
  encodedRecording?: EncodedRecordingCapture;
  outputs?: Record<string, DataValue>;
  status: 'succeeded' | 'failed' | 'suspicious';
  durationMs: number;
  errorMessage?: string;
  failure?: { error: unknown };
  cost?: ExecutionRunCost;
};

/** Unsettled executions retain a known subtotal, but never claim completeness. */
export function getExecutionRunCostSnapshot(
  processor: Pick<NodeCreatedProcessor['processor'], 'isRunning' | 'getRunCostSnapshot'>,
): ExecutionRunCost {
  try {
    const cost = processor.getRunCostSnapshot();
    return processor.isRunning && cost.status !== 'unknown'
      ? { status: 'partial', knownCostUsd: cost.knownCostUsd }
      : cost;
  } catch {
    return { status: 'unknown', knownCostUsd: null };
  }
}

export const RECORDING_SETTLEMENT_TIMEOUT_MS = 5_000;

/** A transport's terminal notification must not wait for cancellation cleanup.
 * Capture after physical settlement, or a conservative subtotal at the bound.
 * The returned flush is idempotent and lets shutdown preserve current evidence. */
export function finalizeExecutionRecordingAfterSettlement(
  processor: Pick<NodeCreatedProcessor['processor'], 'isRunning' | 'getRunCostSnapshot' | 'waitForRunCompletion'>,
  persist: (cost: ExecutionRunCost) => void,
): () => void {
  let finalized = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = () => {
    if (finalized) return;
    finalized = true;
    clearTimeout(timer);
    try {
      persist(getExecutionRunCostSnapshot(processor));
    } catch {
      console.error('[workflow-execution] Recording finalization failed.');
    }
  };
  try {
    if (processor.isRunning) {
      timer = setTimeout(finish, RECORDING_SETTLEMENT_TIMEOUT_MS);
      timer.unref?.();
      void processor.waitForRunCompletion().then(finish, finish);
    } else finish();
  } catch {
    finish();
  }
  return finish;
}
export function getExecutionErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
export const getExecutionOutputStatus = getGraphOutputStatus;
function disposeProcessor(processor: ExecutionSessionProcessor): void {
  try {
    processor.dispose();
  } catch {
    // Cleanup must not replace a completed result or prevent its evidence from
    // being persisted. Exception contents may contain provider credentials.
    console.error('[workflow-execution] Processor cleanup failed; resources may remain allocated.');
  }
}

/** Owns one processor through its full terminal, including post-response work.
 * Transports deliver foreground outputs; they never own tail completion or
 * release this processor early on a response-writing failure. Persistence is
 * deliberately caller-owned (Evaluation artifacts differ from workflow runs). */
export class ExecutionSession {
  readonly #evidence?: RunEvidenceInput;
  readonly #beginEvidence?: BeginExecutionEvidence;
  readonly recorder: ExecutionRecorder | null = null;
  #started = false;
  constructor(
    readonly processor: ExecutionSessionProcessor,
    options: {
      recording: boolean;
      recorderOptions?: ConstructorParameters<typeof ExecutionRecorder>[0];
      evidence?: RunEvidenceInput;
      beginEvidence?: BeginExecutionEvidence;
    },
  ) {
    this.#evidence = options.recording ? options.evidence : undefined;
    this.#beginEvidence = options.beginEvidence;
    try {
      this.recorder = options.recording ? new ExecutionRecorder(options.recorderOptions) : null;
      this.recorder?.record(processor.processor);
    } catch (error) {
      if (this.recorder) recordingMemory.discard(this.recorder);
      disposeProcessor(processor);
      throw error;
    }
  }
  async run(
    onForeground?: (outputs: Record<string, DataValue>, graphSettled?: boolean) => void | Promise<void>,
  ): Promise<ExecutionSessionResult> {
    if (this.#started) throw new Error('An execution session can run only once.');
    this.#started = true;
    const startedAt = performance.now();
    const result: ExecutionSessionResult = {
      invoked: false,
      createdAt: new Date().toISOString(),
      recorder: this.recorder,
      status: 'succeeded',
      durationMs: 0,
    };
    let evidence: ExecutionEvidenceOwner | undefined;
    try {
      if (this.#evidence) {
        evidence = startExecutionEvidence(this.#evidence, this.#beginEvidence, result.createdAt);
        result.evidenceHandle = evidence?.handle;
      }
      result.invoked = true;
      const foreground = await this.processor.run();
      try {
        await onForeground?.(foreground, !this.processor.processor.isRunning);
      } catch (error) {
        result.failure = { error };
      }
      const outputs = await this.processor.processor.waitForRunCompletion();
      result.outputs = outputs;
      result.status = getExecutionOutputStatus(outputs);
    } catch (error) {
      result.status = 'failed';
      result.errorMessage = getExecutionErrorMessage(error);
      result.failure = { error };
    } finally {
      result.durationMs = performance.now() - startedAt;
      result.rootRunCompletion = this.processor.processor.getRootRunCompletion?.();
      if (this.recorder) {
        result.cost = getExecutionRunCostSnapshot(this.processor.processor);
      }
      const unfinished = this.processor.processor.isRunning;
      if (unfinished) {
        if (this.recorder) {
          recordingMemory.discard(this.recorder);
          reportRecordingFailure(undefined, {
            correlationId: this.#evidence?.executionIdentity?.correlationId,
            phase: 'cleanup',
          });
        }
        result.recorder = null;
      }
      if (evidence) {
        const owner = evidence;
        const outcome = {
          state: unfinished ? ('unknown' as const) : result.status,
          durationMs: result.durationMs,
          cost: result.cost,
        };
        const correlationId = this.#evidence?.executionIdentity?.correlationId;
        result.evidenceCompletion = completeRunEvidence(owner, outcome, correlationId);
      }
      disposeProcessor(this.processor);
    }
    return result;
  }
}
