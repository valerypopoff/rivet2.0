import { prepareRuntimeLibrariesForExecution } from './backend.js';
import { ManagedCodeRunner as ManagedCodeRuntime, type ManagedCodeRunnerOptions } from './managed-code-runtime.js';

export * from './managed-code-runtime.js';

/** API composition supplies the repository-owned library provider. Execution
 * children import the runtime leaf and provide their run-scoped RPC instead. */
export class ManagedCodeRunner extends ManagedCodeRuntime {
  constructor(runtimeLibrariesRoot: string, options: ManagedCodeRunnerOptions = {}) {
    super(runtimeLibrariesRoot, {
      ...options,
      prepareRuntimeLibraries: options.prepareRuntimeLibraries ?? prepareRuntimeLibrariesForExecution,
    });
  }
}
