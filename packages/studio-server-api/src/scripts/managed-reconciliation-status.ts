import 'dotenv/config';

import { getManagedReconciliationStatus } from '../routes/workflows/managed/reconciliation.js';
import { readInstalledWorkflowStorageConfig, withReadOnlyWorkflowCatalog } from '../operator-storage.js';

async function main(): Promise<void> {
  const config = await readInstalledWorkflowStorageConfig();
  const status = await withReadOnlyWorkflowCatalog(config, getManagedReconciliationStatus);
  process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
}

void main().catch((error) => {
  console.error(
    `[managed-reconciliation] Could not read reconciliation status: ${
      error instanceof Error ? error.message : String(error)
    }`,
  );
  process.exitCode = 1;
});
