import { parentPort, workerData } from 'node:worker_threads';
import { getHeapStatistics } from 'node:v8';
import { S3ManagedWorkflowBlobStore, type ManagedWorkflowObjectStorageConfig } from './managed/blob-store.js';
import { decodeManagedArtifact, parseManagedArtifactDescriptor } from './managed/artifact-descriptor.js';
import { inspectReferenceContents, referenceInspectionFailure } from './reference-inspection.js';
import { REFERENCE_RECOVERY_LIMITS as limits } from './reference-recovery-limits.js';

const passId: string = workerData.passId;
let store: S3ManagedWorkflowBlobStore | undefined;
let active = false;
let stopping = false;
let reading: AbortController | undefined;
parentPort!.postMessage({ kind: 'ready', passId, heapBytes: getHeapStatistics().heap_size_limit });
parentPort!.on(
  'message',
  async (message: {
    kind: 'init' | 'inspect' | 'stop';
    passId: string;
    storage?: ManagedWorkflowObjectStorageConfig;
    projectId: string;
    revisionId: string;
    key: string;
  }) => {
    if (message.passId !== passId) throw new Error('Invalid reference inspection lifetime');
    if (message.kind === 'stop') {
      stopping = true;
      reading?.abort();
      store?.dispose();
      if (!active) parentPort!.close();
      return;
    }
    if (active || stopping) throw new Error('Invalid reference inspection lifetime');
    if (message.kind === 'init' && !store && message.storage) {
      store = new S3ManagedWorkflowBlobStore(message.storage, 'workflows', { maxAttempts: 1 });
      parentPort!.postMessage({ kind: 'initialized', passId });
      return;
    }
    if (message.kind !== 'inspect' || !store) throw new Error('Invalid reference inspection command');
    active = true;
    const readTimeout = AbortSignal.timeout(limits.readMs);
    let storedBytes: number | undefined;
    let decodedBytes: number | undefined;
    try {
      const descriptor = parseManagedArtifactDescriptor(message.key);
      if (
        descriptor &&
        (descriptor.storedBytes > limits.artifactBytes || descriptor.decodedBytes > limits.artifactBytes)
      )
        throw new Error('Oversized artifact');
      reading = new AbortController();
      const bytes = await store.getBytes(message.key, {
        signal: AbortSignal.any([reading.signal, readTimeout]),
        maxBytes: limits.artifactBytes,
      });
      storedBytes = bytes.byteLength;
      parentPort!.postMessage({ kind: 'inspecting', passId, revisionId: message.revisionId });
      const contents = await decodeManagedArtifact(bytes, descriptor);
      decodedBytes = Buffer.byteLength(contents);
      const value = inspectReferenceContents(contents, message.projectId);
      // Keep message sizing/serialization off the request thread too.
      while (Buffer.byteLength(JSON.stringify({ ...value, canonical: null })) > limits.responseBytes - 1024) {
        if (value.targets.length) value.targets.length = Math.floor(value.targets.length / 2);
        else if (value.issues.length) value.issues.length = Math.floor(value.issues.length / 2);
        else break;
        value.truncated = true;
        value.complete = false;
      }
      parentPort!.postMessage({
        kind: 'result',
        passId,
        revisionId: message.revisionId,
        value,
        storedBytes,
        decodedBytes,
      });
    } catch {
      if (stopping) return;
      if (storedBytes === undefined && readTimeout.aborted) {
        parentPort!.postMessage({ kind: 'timeout', passId, revisionId: message.revisionId });
        return;
      }
      parentPort!.postMessage({
        kind: 'result',
        passId,
        revisionId: message.revisionId,
        value: referenceInspectionFailure('unreadable-artifact'),
        storedBytes,
        decodedBytes,
      });
    } finally {
      active = false;
      reading = undefined;
      if (stopping) parentPort!.close();
    }
  },
);
