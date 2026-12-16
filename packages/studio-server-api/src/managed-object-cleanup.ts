import { DeleteObjectsCommand, ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';

// Maintenance operations must validate a full page before acting on any of it.
// S3 keys are opaque. Removing a slash or whitespace could target a different object.
export async function* listManagedObjectPages(client: S3Client, bucket: string, prefix: string) {
  if (!prefix) throw new Error('Object cleanup requires a nonempty prefix.');
  const seen = new Set<string>();
  let token: string | undefined;
  while (true) {
    const page = await client.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }),
    );
    if (typeof page.IsTruncated !== 'boolean') throw new Error('Object listing did not confirm completeness.');
    if (page.IsTruncated) {
      token = page.NextContinuationToken;
      if (!token) throw new Error('Object listing was truncated without a continuation token.');
      if (seen.has(token)) throw new Error('Object listing returned the same continuation token more than once.');
      seen.add(token);
    }
    yield (page.Contents ?? []).map((entry) => {
      if (!entry.Key?.startsWith(prefix)) throw new Error('Object listing returned a key outside the requested prefix.');
      return { key: entry.Key, size: entry.Size ?? 0, lastModified: entry.LastModified?.toISOString() ?? null };
    });
    if (!page.IsTruncated) return;
  }
}

export async function deleteManagedObjectBatch(client: S3Client, bucket: string, prefix: string, keys: string[]) {
  if (!keys.length) return 0;
  if (!prefix || keys.some((key) => !key.startsWith(prefix))) {
    throw new Error('Refusing to delete an object outside the requested prefix.');
  }
  const result = await client.send(
    new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true } }),
  );
  // DeleteObjects can return HTTP 200 with failures for individual keys.
  if (result.Errors?.length) {
    const details = result.Errors.slice(0, 3)
      .map((error) => `${error.Key ?? 'unknown key'} (${error.Code ?? 'unknown error'})`)
      .join(', ');
    throw new Error(`Object deletion failed for ${result.Errors.length} object(s): ${details}`);
  }
  return keys.length;
}
