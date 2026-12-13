import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { withLocalSourceBudget } from '../local-metadata/source-budget.js';
import { readMigrationSourceUtf8 } from '../scripts/migration-source-utf8.js';
import { iterateSourceRecordings } from '../local-metadata/filesystem-recording-source.js';
import { getRecordingArtifactPath } from '../routes/workflows/recordings-artifacts.js';
import { withEnvOverride } from './helpers/workflow-api-harness.js';
import { localUpgradeFailure } from '../local-metadata/upgrade-diagnostics.js';
import { readWorkflowMigrationTargetConfig } from '../scripts/migrate-workflow-storage-lib.js';
import { collectSourceAppSettings } from '../scripts/migrate-app-settings.js';

const target = readWorkflowMigrationTargetConfig({
  RIVET_MIGRATION_TARGET_DATABASE_URL: 'postgresql://fixture:fixture@localhost/fixture',
  RIVET_MIGRATION_TARGET_DATABASE_SSL_MODE: 'disable',
  RIVET_MIGRATION_TARGET_S3_BUCKET: 'fixture',
  RIVET_MIGRATION_TARGET_S3_ENDPOINT: 'http://localhost:9000',
  RIVET_MIGRATION_TARGET_S3_REGION: 'us-east-1',
  RIVET_MIGRATION_TARGET_S3_PREFIX: 'fixture/',
  RIVET_MIGRATION_TARGET_S3_FORCE_PATH_STYLE: 'true',
  RIVET_MIGRATION_TARGET_S3_ACCESS_KEY_ID: 'fixture',
  RIVET_MIGRATION_TARGET_S3_SECRET_ACCESS_KEY: 'fixture',
});

test('source settings files and catalog rows honor the decoded bundle budget', async (t) => {
  const appData = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-settings-budget-'));
  t.after(() => fs.rm(appData, { recursive: true, force: true }));
  await withEnvOverride('RIVET_EXTRA_ROOTS', appData, async () => {
    await withEnvOverride('RIVET_LOCAL_METADATA_MAX_BUNDLE_MIB', '1', async () => {
      await fs.mkdir(path.join(appData, 'settings'));
      await fs.writeFile(path.join(appData, 'settings', 'environment-variables.json'), ' '.repeat(2 * 1048576));
      await assert.rejects(collectSourceAppSettings(appData, target), isBundleLimit);
      const catalog = {
        listKeys: () => [],
        read: async () => ({ value: { oversized: 'x'.repeat(2 * 1048576) } }),
      };
      await assert.rejects(collectSourceAppSettings(appData, target, catalog as never), isBundleLimit);
    });
  });
});

function isBundleLimit(error: unknown): boolean {
  assert.equal(localUpgradeFailure('workflows', error).reason, 'source-bundle-limit');
  return true;
}

test('decoded source budget is per bundle, accumulates across files, and isolates concurrent reads', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-source-budget-'));
  try {
    const file = path.join(root, 'small');
    await fs.writeFile(file, 'x'.repeat(600 * 1024));
    await withEnvOverride('RIVET_LOCAL_METADATA_MAX_BUNDLE_MIB', '1', async () => {
      await Promise.all([
        withLocalSourceBudget(() => readMigrationSourceUtf8(file)),
        withLocalSourceBudget(() => readMigrationSourceUtf8(file)),
      ]);
      await assert.rejects(
        withLocalSourceBudget(async () => {
          await readMigrationSourceUtf8(file);
          await readMigrationSourceUtf8(file);
        }),
        isBundleLimit,
      );
      await withLocalSourceBudget(() => readMigrationSourceUtf8(file), { reuse: true });
      await assert.rejects(
        withLocalSourceBudget(async () => {
          await readMigrationSourceUtf8(file);
          await withLocalSourceBudget(() => readMigrationSourceUtf8(file), { reuse: true });
        }),
        isBundleLimit,
      );
      await fs.writeFile(file, 'x'.repeat(2 * 1048576));
      await assert.rejects(
        withLocalSourceBudget(() => readMigrationSourceUtf8(file)),
        isBundleLimit,
      );
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
test('legacy gzip bombs are refused by the recording source iterator before payload allocation', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-bounded-recording-'));
  try {
    await withEnvOverride('RIVET_EXTRA_ROOTS', root, async () => {
      const bundle = path.join(root, 'project', 'run');
      await fs.mkdir(bundle, { recursive: true });
      await fs.writeFile(getRecordingArtifactPath(bundle, 'recording', 'gzip'), gzipSync('x'.repeat(2 * 1048576)));
      await fs.writeFile(getRecordingArtifactPath(bundle, 'replay-project', 'identity'), '{}');
      await fs.writeFile(
        path.join(bundle, 'metadata.json'),
        JSON.stringify({
          version: 1,
          id: 'run',
          sourceProjectMetadataId: 'project',
          sourceProjectName: 'project',
          sourceProjectPath: '/workflows/project.rivet-project',
          sourceProjectRelativePath: 'project.rivet-project',
          endpointNameAtExecution: 'project',
          createdAt: '2026-01-01T00:00:00.000Z',
          runKind: 'published',
          status: 'succeeded',
          durationMs: 1,
        }),
      );
      await withEnvOverride('RIVET_LOCAL_METADATA_MAX_BUNDLE_MIB', '1', async () => {
        await assert.rejects(iterateSourceRecordings(root, [{ workflowId: 'project' }]).next(), isBundleLimit);
      });
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
