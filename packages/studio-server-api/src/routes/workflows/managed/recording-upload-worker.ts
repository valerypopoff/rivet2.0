import { parentPort, workerData } from 'node:worker_threads';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createManagedWorkflowS3ClientConfig } from './blob-store.js';
import type { UploadFailure, UploadRequest } from './recording-uploads.js';

const client = new S3Client(createManagedWorkflowS3ClientConfig(workerData.storage));

parentPort!.on('message', async ({ input, port }: UploadRequest) => {
  const controller = new AbortController();
  port.once('close', () => controller.abort());
  try {
    await client.send(new PutObjectCommand(input), { abortSignal: controller.signal });
    port.postMessage(null);
  } catch (error) {
    // Structured cloning an Error drops the SDK status and transport code.
    const { name, message, code, $metadata } = error as UploadFailure;
    port.postMessage({ name, message, code, $metadata } satisfies UploadFailure);
  } finally {
    port.close();
  }
});
