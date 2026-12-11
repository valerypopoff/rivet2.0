import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  defaultApiTestFiles,
  deployApiTestFiles,
  kubernetesApiTestFiles,
  manualApiTestFiles,
} from './api-test-files.mjs';
import {
  parseTestShardOptions as parseApiTestOptions,
  selectTestShard as selectApiTestShard,
} from '../../../scripts/ci/test-shard-options.mjs';

export { parseApiTestOptions, selectApiTestShard };

export function selectApiTestPlan(shardIndex, shardCount) {
  return { files: selectApiTestShard(defaultApiTestFiles, shardIndex, shardCount) };
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(scriptDir, '..', '..', '..');
const apiRoot = path.join(rootDir, 'packages', 'studio-server-api');
const yarnPath = path.join(rootDir, '.yarn', 'releases', 'yarn-4.17.1.cjs');

export function listApiTestFiles(testsDirectory, relativeDirectory = 'src/tests') {
  return fs
    .readdirSync(testsDirectory, { withFileTypes: true })
    .flatMap((entry) => {
      const relativePath = `${relativeDirectory}/${entry.name}`;
      if (entry.isDirectory()) {
        return listApiTestFiles(path.join(testsDirectory, entry.name), relativePath);
      }
      return entry.isFile() && /\.(?:test|spec)\.(?:[cm]?ts|tsx)$/.test(entry.name) ? [relativePath] : [];
    })
    .sort();
}

export function listDiscoveredApiTests() {
  return listApiTestFiles(path.join(apiRoot, 'src', 'tests'));
}

export function verifyApiTestManifest() {
  const allManifestFiles = [
    ...defaultApiTestFiles,
    ...deployApiTestFiles,
    ...kubernetesApiTestFiles,
    ...manualApiTestFiles,
  ];
  const duplicates = allManifestFiles.filter((file, index) => allManifestFiles.indexOf(file) !== index);
  if (duplicates.length > 0) {
    throw new Error(`API test manifest contains duplicate entries: ${[...new Set(duplicates)].join(', ')}`);
  }
  const sortedManifest = [...allManifestFiles].sort();
  const discovered = listDiscoveredApiTests();
  if (JSON.stringify(sortedManifest) !== JSON.stringify(discovered)) {
    const missing = discovered.filter((file) => !sortedManifest.includes(file));
    const stale = sortedManifest.filter((file) => !discovered.includes(file));
    throw new Error(
      `API test manifest is stale. Missing: ${missing.join(', ') || 'none'}. Stale: ${stale.join(', ') || 'none'}.`,
    );
  }
  if (JSON.stringify(defaultApiTestFiles) !== JSON.stringify([...defaultApiTestFiles].sort())) {
    throw new Error('Default API test manifest must remain sorted for deterministic sharding.');
  }
}

export async function runApiTests({ shardIndex = 0, shardCount = 1, files } = {}) {
  verifyApiTestManifest();
  const selectedFiles = files ?? selectApiTestPlan(shardIndex, shardCount).files;
  if (selectedFiles.length === 0) {
    throw new Error(`API test shard ${shardIndex + 1}/${shardCount} is empty.`);
  }

  console.log(`[api-tests] Running shard ${shardIndex + 1}/${shardCount}: ${selectedFiles.length} files.`);
  await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [yarnPath, 'workspace', '@valerypopoff/rivet-studio-server-api', 'run', 'test:files', ...selectedFiles],
      {
        cwd: rootDir,
        env: process.env,
        shell: false,
        stdio: 'inherit',
      },
    );
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`API test shard exited with code ${code ?? 'unknown'}.`));
      }
    });
  });
}

async function main() {
  if (process.argv.length === 3 && process.argv[2] === '--deploy-tooling')
    return runApiTests({ files: deployApiTestFiles });
  if (process.argv.length === 3 && process.argv[2] === '--manual') return runApiTests({ files: manualApiTestFiles });
  const { shardIndex, shardCount, check } = parseApiTestOptions(process.argv.slice(2));
  if (check) {
    verifyApiTestManifest();
    if (selectApiTestPlan(shardIndex, shardCount).files.length === 0) {
      throw new Error(`API test shard ${shardIndex + 1}/${shardCount} is empty.`);
    }
    console.log(
      `[api-tests] Manifest covers ${defaultApiTestFiles.length} default, ${deployApiTestFiles.length} deploy, ${manualApiTestFiles.length} manual and ${kubernetesApiTestFiles.length} Kubernetes tests.`,
    );
    return;
  }
  await runApiTests({ shardIndex, shardCount });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
