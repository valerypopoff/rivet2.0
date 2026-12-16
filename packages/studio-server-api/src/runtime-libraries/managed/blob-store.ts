import {
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { NodeHttpHandler } from '@smithy/node-http-handler';

import { deleteManagedObjectBatch, listManagedObjectPages } from '../../managed-object-cleanup.js';
import { createManagedObjectStorageHttpHandlerOptions } from '../../managed-health.js';
import { createManagedBucketCommand } from '../../managed-bucket-creation.js';
import { observeObjectStorageOperation } from '../../metrics.js';
import type { RuntimeHealthCheckContext } from '../../runtime-health.js';
import type { ManagedRuntimeLibrariesConfig } from '../config.js';

export interface RuntimeLibrariesBlobStore {
  initialize?(): Promise<void>;
  checkHealth?(context?: RuntimeHealthCheckContext): Promise<void>;
  dispose?(): void;
  putBuffer(key: string, contents: Buffer, contentType?: string): Promise<void>;
  getBuffer(key: string): Promise<Buffer>;
}

export type RuntimeLibrariesBlobObject = {
  key: string;
  size: number;
  lastModified: string | null;
};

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

export function getRuntimeLibrariesBlobPrefix(prefix: string): string {
  return normalizeKeyPrefix(prefix);
}

export function getRuntimeLibrariesBlobKeyWithPrefix(prefix: string, key: string): string {
  return `${normalizeKeyPrefix(prefix)}${normalizeBlobKey(key)}`;
}

export function createRuntimeLibrariesBlobKey(...segments: string[]): string {
  return segments
    .filter(Boolean)
    .map((segment) => normalizeBlobKey(segment))
    .join('/');
}

export function createRuntimeLibraryReleaseArtifactKey(releaseId: string): string {
  return createRuntimeLibrariesBlobKey('releases', releaseId, 'release.tar');
}

export function createRuntimeLibrariesS3ClientConfig(config: ManagedRuntimeLibrariesConfig): S3ClientConfig {
  const clientConfig: S3ClientConfig = {
    region: config.objectStorageRegion,
    forcePathStyle: config.objectStorageForcePathStyle,
    requestHandler: new NodeHttpHandler(createManagedObjectStorageHttpHandlerOptions()),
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

export async function listRuntimeLibrariesBlobObjects(
  config: ManagedRuntimeLibrariesConfig,
): Promise<RuntimeLibrariesBlobObject[]> {
  return observeObjectStorageOperation('runtime_libraries', 'list', async () => {
    const client = new S3Client(createRuntimeLibrariesS3ClientConfig(config));
    const prefix = getRuntimeLibrariesBlobPrefix(config.objectStoragePrefix);
    const objects: RuntimeLibrariesBlobObject[] = [];
    try {
      for await (const page of listManagedObjectPages(client, config.objectStorageBucket, prefix)) {
        for (const object of page) {
          // Ignore the optional zero-length folder marker at the prefix itself.
          if (object.key !== prefix) objects.push({ ...object, key: object.key.slice(prefix.length) });
        }
      }
    } finally {
      client.destroy();
    }

    return objects;
  });
}
export async function deleteRuntimeLibrariesBlobObjects(
  config: ManagedRuntimeLibrariesConfig,
  keys: string[],
): Promise<number> {
  const uniqueKeys = Array.from(new Set(keys.filter(Boolean)));

  if (uniqueKeys.length === 0) {
    return 0;
  }

  return observeObjectStorageOperation('runtime_libraries', 'delete_many', async () => {
    const client = new S3Client(createRuntimeLibrariesS3ClientConfig(config));
    const prefix = getRuntimeLibrariesBlobPrefix(config.objectStoragePrefix);
    let deletedCount = 0;

    try {
      for (let index = 0; index < uniqueKeys.length; index += 1_000) {
        const batch = uniqueKeys.slice(index, index + 1_000).map((key) => prefix + key);
        deletedCount += await deleteManagedObjectBatch(client, config.objectStorageBucket, prefix, batch);
      }
    } finally {
      client.destroy();
    }

    return deletedCount;
  });
}
export class S3RuntimeLibrariesBlobStore implements RuntimeLibrariesBlobStore {
  readonly #client;
  readonly #bucket;
  readonly #prefix;
  readonly #bucketCreation;

  constructor(config: ManagedRuntimeLibrariesConfig) {
    this.#client = new S3Client(createRuntimeLibrariesS3ClientConfig(config));
    this.#bucket = config.objectStorageBucket;
    this.#bucketCreation = createManagedBucketCommand(config);
    this.#prefix = normalizeKeyPrefix(config.objectStoragePrefix);
  }

  #key(key: string): string {
    return `${this.#prefix}${normalizeBlobKey(key)}`;
  }

  async initialize(): Promise<void> {
    await observeObjectStorageOperation('runtime_libraries', 'health', async () => {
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
          // A second process can win the initial bucket-creation race.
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
    await observeObjectStorageOperation('runtime_libraries', 'health', () =>
      this.#client.send(
        new HeadBucketCommand({ Bucket: this.#bucket }),
        context ? { abortSignal: context.signal } : undefined,
      ),
    );
  }

  dispose(): void {
    this.#client.destroy();
  }

  async putBuffer(key: string, contents: Buffer, contentType = 'application/octet-stream'): Promise<void> {
    await observeObjectStorageOperation('runtime_libraries', 'put', () =>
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

  async getBuffer(key: string): Promise<Buffer> {
    return observeObjectStorageOperation('runtime_libraries', 'get', async () => {
      const response = await this.#client.send(
        new GetObjectCommand({
          Bucket: this.#bucket,
          Key: this.#key(key),
        }),
      );

      if (!response.Body) {
        throw new Error(`Object body missing for key ${key}`);
      }

      return Buffer.from(await response.Body.transformToByteArray());
    });
  }
}
