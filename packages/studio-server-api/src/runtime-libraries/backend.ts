import type { RuntimeLibrarySnapshot } from '@valerypopoff/rivet-studio-server-bootstrap/runtime-release-cache';
import type { RuntimeLibraryJobObserver } from './job-observation.js';

import type { RuntimeHealthCheckContext } from '../runtime-health.js';

import type {
  RuntimeLibrariesState,
  RuntimeLibraryJobState,
  RuntimeLibraryPackageSpec,
  RuntimeLibraryReplicaCleanupResult,
} from '../../../studio-server-shared/runtime-library-types.js';
import { ManagedRuntimeLibrariesBackend } from './managed/backend.js';
import { RuntimeLibraryServices } from './services.js';

export interface RuntimeLibrariesBackend {
  initialize(): Promise<void>;
  checkHealth?(context?: RuntimeHealthCheckContext): Promise<void>;
  prepareForExecution(): Promise<RuntimeLibrarySnapshot | null>;
  getState(): Promise<RuntimeLibrariesState>;
  enqueueInstall(packages: RuntimeLibraryPackageSpec[]): Promise<RuntimeLibraryJobState>;
  enqueueRemove(packageNames: string[]): Promise<RuntimeLibraryJobState>;
  getJob(jobId: string): Promise<RuntimeLibraryJobState | null>;
  cancelJob(jobId: string): Promise<RuntimeLibraryJobState | null>;
  clearStaleReplicaStatuses(): Promise<RuntimeLibraryReplicaCleanupResult>;
  subscribeJob(jobId: string, observer: RuntimeLibraryJobObserver): () => void;
  beginDrain?(): void;
  drainAcceptedWork?(): Promise<void>;
  dispose?(): Promise<void>;
}

let services: RuntimeLibraryServices | undefined;
let draining = false;

export function getRuntimeLibrariesBackend(): RuntimeLibrariesBackend {
  if (!services) {
    if (draining) throw new Error('Runtime-library services are draining.');
    services = new RuntimeLibraryServices(() => new ManagedRuntimeLibrariesBackend());
  }
  return services.get();
}

export function beginRuntimeLibrariesDrain(): void {
  draining = true;
  services?.beginDrain();
}

export async function drainRuntimeLibrariesAcceptedWork(): Promise<void> {
  beginRuntimeLibrariesDrain();
  await services?.drainAcceptedWork();
}

export async function initializeRuntimeLibrariesBackend(): Promise<void> {
  await getRuntimeLibrariesBackend().initialize();
}

export async function checkRuntimeLibrariesHealth(context?: RuntimeHealthCheckContext): Promise<void> {
  if (!process.env.RIVET_RUNTIME_LIBRARIES_ROOT?.trim()) return;
  const backend = getRuntimeLibrariesBackend();
  await backend.checkHealth?.(context);
}

export async function prepareRuntimeLibrariesForExecution(): Promise<RuntimeLibrarySnapshot | null> {
  return getRuntimeLibrariesBackend().prepareForExecution();
}

export async function disposeRuntimeLibrariesBackend(): Promise<void> {
  const owner = services;
  if (!owner) return;
  await owner.dispose();
  if (services === owner) services = undefined;
}
