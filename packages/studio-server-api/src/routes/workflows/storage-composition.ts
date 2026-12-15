import { flushLLMProfileHealthRecordingOutcomes } from '../../llm-profile-health/recording-outcomes.js';
import { getApiRuntimeProfile } from '../../runtime-profile.js';
import { ManagedWorkflowBackend } from './managed/backend.js';
import { createManagedWorkflowOperations } from './managed/operations.js';
import { flushEvidenceWork } from './recording-evidence-work.js';
import { flushWorkflowExecutionRecordingPersistence } from './recording-persistence.js';
import { getManagedWorkflowStorageConfig } from './storage-config.js';
import { WorkflowStorageServices } from './storage-services.js';

/** The sole serving backend. Historical readers belong to offline migration only. */
export function createWorkflowStorageServices(): WorkflowStorageServices {
  const config = getManagedWorkflowStorageConfig();
  return new WorkflowStorageServices({
    createManaged: () =>
      new ManagedWorkflowBackend(config, undefined, {
        createOperations: createManagedWorkflowOperations,
        recordingUploads: getApiRuntimeProfile() === 'execution',
      }),
    flushRecordings: async () => {
      await flushEvidenceWork();
      await flushWorkflowExecutionRecordingPersistence();
    },
    flushRecordingOutcomes: flushLLMProfileHealthRecordingOutcomes,
  });
}

let servingServices: WorkflowStorageServices | undefined;
export function getWorkflowStorageServices(): WorkflowStorageServices {
  return (servingServices ??= createWorkflowStorageServices());
}
export function peekWorkflowStorageServices(): WorkflowStorageServices | undefined {
  return servingServices;
}
export async function disposeWorkflowStorageServices(): Promise<void> {
  const owner = servingServices;
  if (!owner) return;
  await owner.dispose();
  if (servingServices === owner) servingServices = undefined;
}
