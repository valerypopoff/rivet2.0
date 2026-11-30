import { initializeRuntimeLibrariesBackend } from './backend.js';
/** Runtime-library authority is PostgreSQL and object storage in every installation. */
export async function reconcileRuntimeLibraries(): Promise<void> {
  await initializeRuntimeLibrariesBackend();
}
