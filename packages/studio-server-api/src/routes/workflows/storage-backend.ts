import type { ManagedReconciliationFindingDetailQuery } from './managed/reconciliation.js';
import type { RuntimeHealthCheckContext } from '../../runtime-health.js';
import {
  disposeWorkflowRecordingQueuePolicy,
  initializeWorkflowRecordingQueuePolicy,
} from './recording-persistence.js';
import {
  disposeWorkflowStorageServices,
  getWorkflowStorageServices,
  peekWorkflowStorageServices,
} from './storage-composition.js';

const getManaged = () => getWorkflowStorageServices().getManaged();

export async function checkWorkflowStorageHealth(context?: RuntimeHealthCheckContext): Promise<void> {
  await (await getManaged()).checkHealth(context);
}

export async function initializeWorkflowStorage(): Promise<void> {
  await initializeWorkflowRecordingQueuePolicy();
  await getWorkflowStorageServices().initialize();
}

export async function getLLMProfileHealthStore() {
  return (await getManaged()).getLLMProfileHealthStore();
}

export async function getEvaluationStore() {
  return (await getManaged()).getEvaluationStore();
}

export async function getHostedEvaluationCoordinator() {
  return (await getManaged()).getHostedEvaluationCoordinator();
}

export async function disposeWorkflowStorage(): Promise<void> {
  await disposeWorkflowStorageServices();
  disposeWorkflowRecordingQueuePolicy();
}

export async function drainWorkflowStorageAcceptedWork(): Promise<void> {
  const owner = peekWorkflowStorageServices();
  if (!owner) return;
  await owner.drainAcceptedWork();
  await owner.drain();
}
export function beginWorkflowStorageRetirement(): void {
  peekWorkflowStorageServices()?.beginRetirement();
}

export async function listManagedReconciliationFindingDetails(query: ManagedReconciliationFindingDetailQuery) {
  return (await getManaged()).listManagedReconciliationFindingDetails(query);
}
