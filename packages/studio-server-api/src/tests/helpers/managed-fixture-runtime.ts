import type { ManagedFixtureRuntime } from './managed-workflow-suite-harness.js';

/** Only lifecycle operations are admitted. This is not application acceptance. */
export function managedFixtureRuntime(events: string[] = []): ManagedFixtureRuntime {
  const unexpected = async () => {
    throw Error('Unexpected application operation in a fixture lifecycle test');
  };
  return {
    workflowStorageBackend: {
      initializeWorkflowStorage: unexpected,
      disposeWorkflowStorage: async () => {
        events.push('storage-disposed');
      },
      createWorkflowProjectItemWithBackend: unexpected,
      publishWorkflowProjectItemWithBackend: unexpected,
      listWorkflowRecordingWorkflowsWithBackend: unexpected,
      listWorkflowRecordingRunsPageWithBackend: unexpected,
      readWorkflowRecordingArtifactWithBackend: unexpected,
    },
    workflowExecution: {},
    persistence: {
      flushWorkflowExecutionRecordingPersistence: async () => {
        events.push('recordings-flushed');
      },
    },
    runtimeLibraries: {
      disposeRuntimeLibrariesBackend: async () => {
        events.push('libraries-disposed');
      },
    },
    rivetNode: {},
  };
}
