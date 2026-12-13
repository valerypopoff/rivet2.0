import type { ManagedFixtureRuntime } from './managed-workflow-suite-harness.js';

/** Only lifecycle operations are admitted. This is not application acceptance. */
export function managedFixtureRuntime(events: string[] = []): ManagedFixtureRuntime {
  const unexpected = async () => {
    throw Error('Unexpected application operation in a fixture lifecycle test');
  };
  return {
    storage: {
      initializeWorkflowStorage: unexpected,
      disposeWorkflowStorage: async () => {
        events.push('storage-disposed');
      },
      flushWorkflowExecutionRecordingPersistence: async () => {
        events.push('recordings-flushed');
      },
    },
    workflowExecution: {},
    runtimeLibraries: {
      disposeRuntimeLibrariesBackend: async () => {
        events.push('libraries-disposed');
      },
    },
    rivetNode: {},
  };
}
