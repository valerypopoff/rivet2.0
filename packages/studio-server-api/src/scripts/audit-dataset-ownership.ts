import 'dotenv/config';
import { auditManagedDatasetOwnership } from '../routes/workflows/managed/dataset-ownership.js';
import { S3ManagedWorkflowBlobStore } from '../routes/workflows/managed/blob-store.js';
import { readInstalledWorkflowStorageConfig, withReadOnlyWorkflowCatalog } from '../operator-storage.js';

async function main() {
  const [mode, after = '', limit = '50'] = process.argv.slice(2);
  if (mode !== '--read-only' || process.argv.length > 5)
    throw new Error(
      'Usage: audit-dataset-ownership --read-only [afterRevisionId] [pageSize]. Managed storage required.',
    );
  const config = await readInstalledWorkflowStorageConfig();
  const blobs = new S3ManagedWorkflowBlobStore(config);
  try {
    const result = await withReadOnlyWorkflowCatalog(config, (pool) =>
      auditManagedDatasetOwnership(
        {
          pool,
          readRevisionContents: async (row) => ({
            contents: await blobs.getText(row.project_blob_key),
            datasetsContents: row.dataset_blob_key ? await blobs.getText(row.dataset_blob_key) : null,
          }),
        },
        { after, limit: Number(limit) },
      ),
    );
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } finally {
    blobs.dispose();
  }
}
void main().catch(() => {
  console.error(
    '[dataset-ownership-audit] Audit failed. Inspect local configuration or use a smaller page; no repair was attempted.',
  );
  process.exitCode = 1;
});
