import { ExecutionRecorder, looseDataValuesToDataValues } from '@valerypopoff/rivet2-node';
import type { WorkflowEndpointSessionFactory } from '../../routes/workflows/execution.js';
import type { ExecutionSessionResult } from '../../routes/workflows/execution-session.js';
import { createServingRuntimeOptions } from '../../routes/workflows/hosted-processor.js';
import { completeRunEvidence, type ExecutionEvidenceOwner } from '../../routes/workflows/execution-evidence-owner.js';
import { deferEvidenceWork } from '../../routes/workflows/recording-evidence-work.js';
import { reportRecordingFailure } from '../../routes/workflows/recording-diagnostics.js';
import { getRootPath } from '../../runtime-libraries/manifest.js';
import type { PrototypeProcess } from './process-pool.js';

/** Development-only bridge for generated endpoint fixtures. Publication loading,
 * environment reads, evidence and persistence remain in their actual owners.
 * Service adapters and the full output/capture transport are not qualified by
 * this bounded pilot. Do not use it for arbitrary projects or serving defaults. */
export function createEndpointPilotSession(child: PrototypeProcess): WorkflowEndpointSessionFactory {
  return async (input, readOptions) => {
    if (input.remoteDebugger) throw new Error('The endpoint pilot does not implement the debugger.');
    const runtime = await createServingRuntimeOptions(input);
    const options = readOptions();
    const executionEnvironment: Record<string, string> = {};
    for (const [name, value] of Object.entries(runtime.executionEnvironment ?? {})) {
      if (typeof value !== 'string') throw new Error('The endpoint pilot requires string environment settings.');
      executionEnvironment[name] = value;
    }
    let started = false;
    return {
      async run(onForeground) {
        if (started) throw new Error('An execution session can run only once.');
        started = true;
        const startedAt = performance.now();
        const snapshot: ExecutionSessionResult = {
          invoked: false,
          createdAt: new Date().toISOString(),
          recorder: null,
          status: 'succeeded',
          durationMs: 0,
        };
        let evidence: ExecutionEvidenceOwner | undefined;
        let foreground: Promise<void> = Promise.resolve();
        let settled = false;
        try {
          if (options.recording && options.evidence) {
            try {
              if (!options.beginEvidence) throw new Error('Recorded execution admission is not configured.');
              evidence = options.beginEvidence({ ...options.evidence, createdAt: snapshot.createdAt });
              snapshot.evidenceHandle = evidence?.handle;
            } catch (error) {
              reportRecordingFailure(error, { projectId: options.evidence.projectId, phase: 'admission' });
            }
          }
          const result = await child.run(
            {
              endpoint: {
                definition: {
                  project: input.project,
                  projectPath: input.projectPath,
                  runtimeLibrariesRoot: getRootPath(),
                  executionEnvironment,
                },
                recorderOptions: {
                  includePartialOutputs: options.recorderOptions?.includePartialOutputs,
                  includeTrace: options.recorderOptions?.includeTrace,
                },
              },
              inputs: looseDataValuesToDataValues(input.inputs),
              context: looseDataValuesToDataValues(input.context),
              recording: options.recording,
            },
            {
              signal: input.abortSignal,
              onEvent(event) {
                if (event.kind === 'started') snapshot.invoked = true;
                if (event.kind === 'foreground') {
                  // External results are encoded beside authored getters/toJSON.
                  // The route retains its existing envelope and duration handling.
                  foreground = Promise.resolve().then(() =>
                    onForeground?.({
                      output: {
                        type: 'any',
                        value: event.json === undefined ? null : (JSON.parse(event.json) as unknown),
                      },
                    }),
                  );
                  void foreground.catch(() => undefined);
                }
              },
            },
          );
          settled = true;
          snapshot.status = result.status;
          snapshot.cost = result.cost;
          if (result.failure) {
            const error = Object.assign(new Error(result.failure.message), { name: result.failure.name });
            snapshot.failure = { error };
            snapshot.errorMessage = error.message;
          }
          if (result.captureError) {
            reportRecordingFailure(new Error(result.captureError.message), {
              projectId: input.project.metadata.id,
              phase: 'serialization',
            });
          }
          if (result.recording) snapshot.recorder = ExecutionRecorder.deserializeFromString(result.recording);
          try {
            await foreground;
          } catch (error) {
            snapshot.failure ??= { error };
          }
        } catch (error) {
          snapshot.status = 'failed';
          snapshot.failure = { error };
          snapshot.errorMessage = error instanceof Error ? error.message : String(error);
        } finally {
          snapshot.durationMs = performance.now() - startedAt;
          if (evidence) {
            const owner = evidence;
            snapshot.evidenceCompletion = deferEvidenceWork(() =>
              completeRunEvidence(
                owner,
                {
                  state: settled ? snapshot.status : 'unknown',
                  durationMs: snapshot.durationMs,
                  cost: snapshot.cost,
                },
                options.evidence?.executionIdentity?.correlationId,
              ),
            );
          }
        }
        return snapshot;
      },
    };
  };
}
