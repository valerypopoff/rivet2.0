import { createHttpError } from '../../utils/httpError.js';
import type { ProjectReferenceQuery } from './data-backend.js';
import { REFERENCE_QUERY_TIMEOUT_MS, remainingReferenceTime, waitForReferenceWork } from './managed/reference-query.js';
import { getWorkflowStorageServices } from './storage-composition.js';

export async function getWorkflowReferences() {
  return getWorkflowStorageServices().getRepository('references');
}

let indexedReferenceChecks = 0;
async function readIndexedReferences(query: ProjectReferenceQuery) {
  query.signal.throwIfAborted();
  if (indexedReferenceChecks >= 2) throw createHttpError(503, 'Reference checks are busy. Try again shortly.');
  indexedReferenceChecks++;
  const deadline = performance.now() + REFERENCE_QUERY_TIMEOUT_MS;
  const bounded = AbortSignal.any([query.signal, AbortSignal.timeout(REFERENCE_QUERY_TIMEOUT_MS)]);
  // Include shared backend initialization in the request budget. Its lifecycle
  // remains owned by storage services even if this caller stops waiting.
  const work = getWorkflowReferences()
    .then((references) => {
      bounded.throwIfAborted();
      remainingReferenceTime(deadline);
      return references.readIndexedProjectReferences({ ...query, signal: bounded, deadline });
    })
    .finally(() => {
      indexedReferenceChecks--;
    });
  try {
    const result = await waitForReferenceWork(work, bounded);
    query.signal.throwIfAborted();
    remainingReferenceTime(deadline);
    return result;
  } catch (error) {
    query.signal.throwIfAborted();
    if (bounded.aborted) throw createHttpError(503, 'Reference checking timed out. Try again shortly.');
    throw error;
  }
}

export async function listIncomingProjectReferences(
  relativePath: string | undefined,
  expectedProjectId: string | undefined,
  signal: AbortSignal,
  graphIds?: readonly string[],
) {
  try {
    return await readIndexedReferences({ relativePath, expectedProjectId, graphIds: graphIds?.slice(), signal });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && 'status' in error) throw error;
    throw createHttpError(503, 'Project references could not be checked. Refresh and try again.');
  }
}
