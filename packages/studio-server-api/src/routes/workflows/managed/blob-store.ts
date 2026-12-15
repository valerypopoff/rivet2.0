import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { signGoogleXmlPrecondition } from '../../../../../studio-server-shared/gcs-xml-signing.js';
import { NodeHttpHandler } from '@smithy/node-http-handler';

import { createManagedObjectStorageHttpHandlerOptions } from '../../../managed-health.js';
import { createManagedBucketCommand } from '../../../managed-bucket-creation.js';
import { observeObjectStorageOperation, type MetricsObjectStorageDomain } from '../../../metrics.js';
import type { RuntimeHealthCheckContext } from '../../../runtime-health.js';
import type { ManagedWorkflowStorageConfig } from '../storage-config.js';
import {
  decodeManagedArtifact,
  ManagedArtifactIntegrityError,
  MAX_MANAGED_ARTIFACT_BYTES,
  parseManagedArtifactDescriptor,
  verifyManagedArtifactBytes,
  type ManagedArtifactDescriptor,
} from './artifact-descriptor.js';
import { RecordingUploads, type TracePut } from './recording-uploads.js';

type ArtifactPutOptions = { signal?: AbortSignal; recordingTrace?: boolean };

export interface ManagedWorkflowBlobStore {
  initialize?(): Promise<void>;
  checkHealth?(context?: RuntimeHealthCheckContext): Promise<void>;
  dispose?(): void;
  putText(key: string, contents: string, contentType?: string): Promise<void>;
  putArtifact?(
    descriptor: ManagedArtifactDescriptor,
    bytes: Uint8Array,
    contentType?: string,
    options?: ArtifactPutOptions,
  ): Promise<void>;
  getText(key: string, options?: { signal?: AbortSignal; maxBytes?: number }): Promise<string>;
  /**
   * Returns bytes which remain stable for bounded worker-side decoding.
   * The extractor copies exactly these bytes before transferring them, so a
   * provider-owned allocation is never detached.
   */
  getBytes?(key: string, options?: { signal?: AbortSignal; maxBytes?: number }): Promise<Uint8Array>;
  /**
   * Reconciliation uses this cheap metadata operation instead of downloading
   * project or recording payloads merely to prove that a referenced object is
   * still present.
   */
  exists?(key: string): Promise<boolean>;
  /**
   * Returns one bounded page scoped to this store's configured prefix. The
   * cursor is the last relative key seen by this store and is persisted only
   * by the reconciliation worker; callers must not derive policy from it.
   */
  listPage?(input: { cursor?: string; pageSize: number }): Promise<ManagedWorkflowBlobPage>;
  delete(key: string | null | undefined): Promise<void>;
}

export type ManagedWorkflowBlobObject = {
  key: string;
  size: number;
  lastModified: string | null;
};

export type ManagedWorkflowBlobPage = {
  objects: ManagedWorkflowBlobObject[];
  nextCursor?: string;
};

export function isMissingManagedWorkflowObject(error: unknown): boolean {
  const failure = error as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
  return failure?.$metadata?.httpStatusCode === 404 || failure?.name === 'NotFound' || failure?.name === 'NoSuchKey';
}

function normalizeKeyPrefix(prefix: string): string {
  const trimmed = prefix.trim().replace(/^\/+/, '');
  if (!trimmed) {
    return '';
  }

  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

function normalizeBlobKey(key: string): string {
  return key.replace(/^\/+/, '').replace(/\\/g, '/');
}

export function createManagedWorkflowBlobKey(...segments: string[]): string {
  return segments
    .filter(Boolean)
    .map((segment) => normalizeBlobKey(segment))
    .join('/');
}

export type ManagedWorkflowObjectStorageConfig = Pick<
  ManagedWorkflowStorageConfig,
  | 'objectStorageBucket'
  | 'objectStorageEndpoint'
  | 'objectStorageRegion'
  | 'objectStoragePrefix'
  | 'objectStorageForcePathStyle'
  | 'objectStorageAccessKeyId'
  | 'objectStorageSecretAccessKey'
>;

class StoredObjectHttpHandler extends NodeHttpHandler {
  constructor(
    options: ConstructorParameters<typeof NodeHttpHandler>[0],
    private readonly googleSecret?: string,
  ) {
    super(options);
  }
  override handle(
    request: Parameters<NodeHttpHandler['handle']>[0],
    options?: Parameters<NodeHttpHandler['handle']>[1],
  ): ReturnType<NodeHttpHandler['handle']> {
    if (this.googleSecret) signGoogleXmlPrecondition(request, this.googleSecret);
    // The SDK serializes the operation in x-id. Other GETs (e.g. listings)
    // return protocol XML, which must not opt into compressed responses.
    if (request.method === 'GET' && request.query?.['x-id'] === 'GetObject') {
      // Preserve stored bytes for size/hash verification before local decoding.
      // Set this AFTER signing: GCS's frontend can append gzip(gfe), which
      // invalidates signatures if Accept-Encoding is a signed header.
      request.headers['accept-encoding'] = 'gzip';
    }
    return super.handle(request, options);
  }
}

export function createManagedWorkflowS3ClientConfig(config: ManagedWorkflowObjectStorageConfig): S3ClientConfig {
  const clientConfig: S3ClientConfig = {
    region: config.objectStorageRegion,
    forcePathStyle: config.objectStorageForcePathStyle,
    requestHandler: new StoredObjectHttpHandler(
      createManagedObjectStorageHttpHandlerOptions(),
      config.objectStorageEndpoint &&
      /(^|\.)storage\.googleapis\.com$/.test(new URL(config.objectStorageEndpoint).hostname)
        ? config.objectStorageSecretAccessKey
        : undefined,
    ),
    credentials: {
      accessKeyId: config.objectStorageAccessKeyId,
      secretAccessKey: config.objectStorageSecretAccessKey,
    },
  };

  if (config.objectStorageEndpoint) {
    clientConfig.endpoint = config.objectStorageEndpoint;
  }

  return clientConfig;
}

export class S3ManagedWorkflowBlobStore implements ManagedWorkflowBlobStore {
  readonly #client;
  readonly #bucket;
  readonly #prefix;
  readonly #metricsDomain;
  readonly #bucketCreation;
  readonly #uploads?: RecordingUploads;

  constructor(
    config: ManagedWorkflowObjectStorageConfig,
    metricsDomain: MetricsObjectStorageDomain = 'workflows',
    options?: { maxAttempts: 1; recordingUploads?: never } | { recordingUploads: boolean; maxAttempts?: never },
  ) {
    this.#client = new S3Client({
      ...createManagedWorkflowS3ClientConfig(config),
      ...(options?.maxAttempts ? { maxAttempts: options.maxAttempts } : {}),
    });
    this.#bucket = config.objectStorageBucket;
    this.#bucketCreation = createManagedBucketCommand(config);
    this.#prefix = normalizeKeyPrefix(config.objectStoragePrefix);
    this.#metricsDomain = metricsDomain;
    if (options?.recordingUploads) this.#uploads = new RecordingUploads(config);
  }

  #key(key: string): string {
    return `${this.#prefix}${normalizeBlobKey(key)}`;
  }

  async initialize(): Promise<void> {
    await observeObjectStorageOperation(this.#metricsDomain, 'health', async () => {
      try {
        await this.#client.send(
          new HeadBucketCommand({
            Bucket: this.#bucket,
          }),
        );
      } catch (error) {
        const statusCode =
          typeof error === 'object' &&
          error != null &&
          '$metadata' in error &&
          typeof (error as { $metadata?: { httpStatusCode?: unknown } }).$metadata?.httpStatusCode === 'number'
            ? (error as { $metadata: { httpStatusCode: number } }).$metadata.httpStatusCode
            : undefined;

        if (statusCode && statusCode !== 404) {
          throw error;
        }

        try {
          await this.#client.send(this.#bucketCreation);
        } catch (createError) {
          // Another API process may have created the bucket after HeadBucket.
          // Only a successful read proves this create failure is harmless.
          try {
            await this.#client.send(new HeadBucketCommand({ Bucket: this.#bucket }));
          } catch {
            throw createError;
          }
        }
      }
    });
  }

  async checkHealth(context?: RuntimeHealthCheckContext): Promise<void> {
    await observeObjectStorageOperation(this.#metricsDomain, 'health', () =>
      this.#client.send(
        new HeadBucketCommand({ Bucket: this.#bucket }),
        context ? { abortSignal: context.signal } : undefined,
      ),
    );
  }

  dispose(): void {
    this.#uploads?.dispose();
    this.#client.destroy();
  }

  async putText(key: string, contents: string, contentType = 'text/plain; charset=utf-8'): Promise<void> {
    await observeObjectStorageOperation(this.#metricsDomain, 'put', () =>
      this.#client.send(
        new PutObjectCommand({
          Bucket: this.#bucket,
          Key: this.#key(key),
          Body: contents,
          ContentType: contentType,
        }),
      ),
    );
  }

  async getText(key: string, options?: { signal?: AbortSignal; maxBytes?: number }): Promise<string> {
    const descriptor = parseManagedArtifactDescriptor(key);
    if (options?.maxBytes !== undefined && descriptor && descriptor.decodedBytes > options.maxBytes)
      throw new Error('Publication artifact exceeds the remaining size budget.');
    // getText's optional ceiling is decoded text; compressed framing can be
    // larger than tiny plaintext. getBytes separately bounds stored bytes.
    const bytes = await this.getBytes(key, descriptor ? { signal: options?.signal } : options);
    const text = await decodeManagedArtifact(bytes, descriptor);
    if (options?.maxBytes !== undefined && Buffer.byteLength(text) > options.maxBytes)
      throw new Error('Publication artifact exceeds the remaining size budget.');
    options?.signal?.throwIfAborted();
    return text;
  }

  async putArtifact(
    descriptor: ManagedArtifactDescriptor,
    bytes: Uint8Array,
    contentType = 'text/plain; charset=utf-8',
    options?: ArtifactPutOptions,
  ): Promise<void> {
    verifyManagedArtifactBytes(bytes, descriptor);
    const input: TracePut = {
      Bucket: this.#bucket,
      Key: this.#key(descriptor.key),
      Body: bytes,
      ContentType: contentType,
      ...(descriptor.encoding === 'gzip' ? { ContentEncoding: 'gzip' } : {}),
      IfNoneMatch: '*',
    };
    const abortSignal = options?.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(300_000)])
      : AbortSignal.timeout(300_000);
    try {
      await observeObjectStorageOperation(this.#metricsDomain, 'put', async () => {
        const upload = options?.recordingTrace ? this.#uploads?.tryPut(input, abortSignal) : undefined;
        await (upload ?? this.#client.send(new PutObjectCommand(input), { abortSignal }));
      });
    } catch (error) {
      if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 412) throw error;
      // An identical immutable upload is idempotent; a corrupt existing object
      // must fail rather than be overwritten or accepted merely by HEAD.
      await this.getBytes(descriptor.key, options);
    }
  }

  async getBytes(key: string, options?: { signal?: AbortSignal; maxBytes?: number }): Promise<Uint8Array> {
    const descriptor = parseManagedArtifactDescriptor(key);
    const limit = Math.min(
      MAX_MANAGED_ARTIFACT_BYTES,
      options?.maxBytes ?? MAX_MANAGED_ARTIFACT_BYTES,
      descriptor?.storedBytes ?? MAX_MANAGED_ARTIFACT_BYTES,
    );
    if (!Number.isSafeInteger(limit) || limit < 0 || (descriptor && descriptor.storedBytes > limit))
      throw new ManagedArtifactIntegrityError('Managed artifact exceeds the requested size.');
    const deadline = AbortSignal.timeout(300_000);
    const signal = options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    return observeObjectStorageOperation(this.#metricsDomain, 'get', async () => {
      const response = await this.#client.send(
        new GetObjectCommand({
          Bucket: this.#bucket,
          Key: this.#key(key),
        }),
        { abortSignal: signal },
      );

      if (!response.Body) {
        throw new Error(`Object body missing for key ${key}`);
      }

      const body = response.Body as AsyncIterable<Uint8Array> & { destroy?(error?: Error): void };
      const abort = () =>
        body.destroy?.(signal.reason instanceof Error ? signal.reason : new Error('Artifact read aborted.'));
      signal.addEventListener('abort', abort, { once: true });
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        signal.throwIfAborted();
        if (response.ContentLength !== undefined && (response.ContentLength > limit || response.ContentLength < 0))
          throw new ManagedArtifactIntegrityError('Managed artifact exceeds its expected size.');
        for await (const chunk of body) {
          signal.throwIfAborted();
          size += chunk.byteLength;
          if (size > limit) throw new ManagedArtifactIntegrityError('Managed artifact exceeds its expected size.');
          chunks.push(chunk);
        }
        signal.throwIfAborted();
        const bytes = Buffer.concat(chunks, size);
        if (descriptor) verifyManagedArtifactBytes(bytes, descriptor);
        return bytes;
      } catch (error) {
        body.destroy?.();
        throw error;
      } finally {
        signal.removeEventListener('abort', abort);
      }
    });
  }

  async exists(key: string): Promise<boolean> {
    try {
      await observeObjectStorageOperation(this.#metricsDomain, 'head', () =>
        this.#client.send(
          new HeadObjectCommand({
            Bucket: this.#bucket,
            Key: this.#key(key),
          }),
        ),
      );
      return true;
    } catch (error) {
      if (isMissingManagedWorkflowObject(error)) return false;
      throw error;
    }
  }

  async listPage(input: { cursor?: string; pageSize: number }): Promise<ManagedWorkflowBlobPage> {
    const pageSize = Number.isFinite(input.pageSize) ? Math.max(1, Math.min(Math.trunc(input.pageSize), 1_000)) : 1;
    return observeObjectStorageOperation(this.#metricsDomain, 'list', async () => {
      const response = await this.#client.send(
        new ListObjectsV2Command({
          Bucket: this.#bucket,
          Prefix: this.#prefix,
          ...(input.cursor !== undefined ? { StartAfter: this.#key(input.cursor) } : {}),
          MaxKeys: pageSize,
        }),
      );
      const entries = response.Contents ?? [];
      const lastListedKey = entries.at(-1)?.Key;
      let nextCursor: string | undefined;
      if (response.IsTruncated) {
        if (!lastListedKey || !lastListedKey.startsWith(this.#prefix)) {
          throw new Error('Object storage returned a truncated page without an advancing key cursor.');
        }
        nextCursor = lastListedKey.slice(this.#prefix.length);
      }
      return {
        objects: entries.flatMap((entry) => {
          if (!entry.Key || !entry.Key.startsWith(this.#prefix)) return [];
          const key = entry.Key.slice(this.#prefix.length);
          // S3-compatible stores may return a zero-byte object exactly at the
          // prefix to emulate a folder. It is not a Rivet object and cannot
          // form a valid durable finding key.
          if (!key) return [];
          return [
            {
              key,
              size: typeof entry.Size === 'number' ? entry.Size : 0,
              lastModified: entry.LastModified?.toISOString() ?? null,
            },
          ];
        }),
        ...(nextCursor !== undefined ? { nextCursor } : {}),
      };
    });
  }
  async delete(key: string | null | undefined): Promise<void> {
    if (!key) {
      return;
    }

    await observeObjectStorageOperation(this.#metricsDomain, 'delete', () =>
      this.#client.send(
        new DeleteObjectCommand({
          Bucket: this.#bucket,
          Key: this.#key(key),
        }),
      ),
    );
  }
}

export class InMemoryManagedWorkflowBlobStore implements ManagedWorkflowBlobStore {
  readonly #objects = new Map<string, string>();

  async putText(key: string, contents: string): Promise<void> {
    this.#objects.set(normalizeBlobKey(key), contents);
  }

  async getText(key: string, options?: { signal?: AbortSignal }): Promise<string> {
    if (options?.signal?.aborted) {
      const error = new Error('Object read aborted');
      error.name = 'AbortError';
      throw error;
    }
    const normalizedKey = normalizeBlobKey(key);
    const contents = this.#objects.get(normalizedKey);
    if (contents == null) {
      throw new Error(`Blob not found: ${key}`);
    }

    return contents;
  }

  async getBytes(key: string, options?: { signal?: AbortSignal }): Promise<Uint8Array> {
    return Buffer.from(await this.getText(key, options), 'utf8');
  }

  async exists(key: string): Promise<boolean> {
    return this.#objects.has(normalizeBlobKey(key));
  }

  async listPage(input: { cursor?: string; pageSize: number }): Promise<ManagedWorkflowBlobPage> {
    const keys = [...this.#objects.keys()].sort();
    const start = input.cursor ? keys.findIndex((key) => key > input.cursor!) : 0;
    const pageSize = Number.isFinite(input.pageSize) ? Math.max(1, Math.trunc(input.pageSize)) : 1;
    const safeStart = start < 0 ? keys.length : start;
    const page = keys.slice(safeStart, safeStart + pageSize);
    return {
      objects: page.map((key) => ({ key, size: Buffer.byteLength(this.#objects.get(key) ?? ''), lastModified: null })),
      ...(safeStart + page.length < keys.length && page.at(-1) ? { nextCursor: page.at(-1) } : {}),
    };
  }

  async delete(key: string | null | undefined): Promise<void> {
    if (!key) {
      return;
    }

    this.#objects.delete(normalizeBlobKey(key));
  }
}

export function createRevisionBlobKey(workflowId: string, revisionId: string, kind: 'project' | 'dataset'): string {
  return createManagedWorkflowBlobKey(
    workflowId,
    'revisions',
    revisionId,
    kind === 'project' ? 'project.rivet-project' : 'dataset.rivet-data',
  );
}

export function createRecordingBlobKey(
  workflowId: string,
  recordingId: string,
  kind: 'recording' | 'replay-project' | 'replay-dataset',
): string {
  const fileName =
    kind === 'recording'
      ? 'recording.rivet-recording'
      : kind === 'replay-project'
        ? 'replay.rivet-project'
        : 'replay.rivet-data';

  return createManagedWorkflowBlobKey(workflowId, 'recordings', recordingId, fileName);
}

/** A failed rewrite can never reserve the physical key of a later attempt. */
export function createRecordingTraceGenerationKey(workflowId: string, recordingId: string): string {
  return createManagedWorkflowBlobKey(
    workflowId,
    'recordings',
    recordingId,
    `recording.${randomUUID()}.rivet-recording`,
  );
}

const REPLAY_SNAPSHOT_COLLECTION = 'recording-project-snapshots';

export function createRecordingProjectSnapshotKey(workflowId: string): string {
  return createManagedWorkflowBlobKey(workflowId, REPLAY_SNAPSHOT_COLLECTION, randomUUID(), 'replay.rivet-project');
}

/** Recognize the namespace even when a descriptor is damaged, so the ordinary deletion path cannot own it. */
export function isRecordingProjectSnapshotKey(key: string): boolean {
  const segments = key.split('/', 5);
  return segments.length === 4 && segments[1] === REPLAY_SNAPSHOT_COLLECTION;
}

/**
 * A reconciliation finding is not by itself permission to delete a key. This
 * narrow grammar recognizes only the immutable revision/recording artifacts
 * that this module creates, preventing a future policy from sweeping an
 * arbitrary object under the workflow-storage prefix.
 */
export function isManagedWorkflowArtifactObjectKey(key: string): boolean {
  const segments = key.split('/');
  if (segments.length !== 4 || segments.some((segment) => !segment || segment !== segment.trim())) return false;
  const [workflowId, collection, objectId, storedFileName] = segments;
  let fileName = storedFileName;
  try {
    if (parseManagedArtifactDescriptor(key)) fileName = storedFileName!.split('.artifact-v1.')[0];
  } catch {
    return false;
  }
  if (!workflowId || !objectId || workflowId === '.' || workflowId === '..' || objectId === '.' || objectId === '..') {
    return false;
  }
  return (
    (collection === 'revisions' && (fileName === 'project.rivet-project' || fileName === 'dataset.rivet-data')) ||
    (collection === REPLAY_SNAPSHOT_COLLECTION &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(objectId) &&
      /^replay\.rivet-project\.artifact-v1\.[a-f0-9]{64}\.\d+\.\d+\.(identity|gzip)$/.test(storedFileName!)) ||
    (collection === 'recordings' &&
      (fileName === 'recording.rivet-recording' ||
        /^recording\.[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.rivet-recording$/.test(fileName!) ||
        fileName === 'replay.rivet-project' ||
        fileName === 'replay.rivet-data'))
  );
}

export function createManagedRevisionId(): string {
  return randomUUID();
}
