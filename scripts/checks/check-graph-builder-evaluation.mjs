import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  parseGraphBuilderDevelopmentFixtureSet,
  parseGraphBuilderEvaluationAssetManifest,
  parseGraphBuilderEvaluationPolicy,
  parseGraphBuilderHiddenHoldoutContract,
} from '../../packages/app/src/features/graphBuilder/evaluation/contracts.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const defaultGraphBuilderEvaluationFixtureDirectory = path.join(
  repoRoot,
  'packages/app/src/features/graphBuilder/evaluation/fixtures',
);

export async function validateGraphBuilderEvaluationAssets({
  fixtureDirectory = defaultGraphBuilderEvaluationFixtureDirectory,
  write = false,
} = {}) {
  const manifestPath = path.join(fixtureDirectory, 'manifest.v7.json');
  let manifestSource = JSON.parse(await readFile(manifestPath, 'utf8'));
  let manifest = parseGraphBuilderEvaluationAssetManifest(manifestSource);
  const assetKinds = new Set(manifest.assets.map((asset) => asset.kind));
  if (assetKinds.size !== manifest.assets.length) {
    throw new Error('Graph Builder evaluation manifest contains a duplicate asset kind.');
  }

  const loadedAssets = new Map();
  const refreshedAssets = [];
  for (const asset of manifest.assets) {
    const assetPath = resolveContainedAssetPath(fixtureDirectory, asset.path);
    const source = await readFile(assetPath, 'utf8');
    const sha256 = hashEvaluationAsset(source);
    if (!write && sha256 !== asset.sha256) {
      throw new Error(
        `Graph Builder evaluation asset is stale: ${asset.path}. Expected ${asset.sha256}, received ${sha256}. ` +
          'Run "yarn check:graph-builder-evaluation --write" after an intentional fixture or policy change.',
      );
    }
    loadedAssets.set(asset.kind, JSON.parse(source));
    refreshedAssets.push({ ...asset, sha256 });
  }

  const policy = parseGraphBuilderEvaluationPolicy(requireAsset(loadedAssets, 'policy'));
  const fixtureSet = parseGraphBuilderDevelopmentFixtureSet(requireAsset(loadedAssets, 'development-fixtures'));
  const editing = parseGraphBuilderDevelopmentFixtureSet(requireAsset(loadedAssets, 'editing-fixtures'));
  if (editing.fixtureSetVersion !== 'editing-v2' || fixtureSet.fixtureSetVersion === 'editing-v2') {
    throw new Error('Editing and development fixtures must use separate suites.');
  }
  const hiddenHoldout = parseGraphBuilderHiddenHoldoutContract(requireAsset(loadedAssets, 'hidden-holdout-contract'));
  validateEvaluationInvariants({ policy, fixtureSet });
  await validateConcreteRuntimeSeams();

  if (write) {
    manifestSource = {
      ...manifestSource,
      fixtureCount: fixtureSet.fixtures.length,
      editingFixtureCount: editing.fixtures.length,
      assets: refreshedAssets,
    };
    await writeFile(manifestPath, `${JSON.stringify(manifestSource, null, 2)}\n`, 'utf8');
    manifest = parseGraphBuilderEvaluationAssetManifest(manifestSource);
  }

  if (manifest.editingFixtureCount !== editing.fixtures.length) throw new Error('Stale editing fixture count.');
  if (manifest.fixtureCount !== fixtureSet.fixtures.length) {
    throw new Error(
      `Graph Builder evaluation fixture count is stale: manifest=${manifest.fixtureCount}, ` +
        `actual=${fixtureSet.fixtures.length}.`,
    );
  }

  return {
    manifest,
    policy,
    fixtureSet,
    editing,
    hiddenHoldout,
  };
}

export function hashEvaluationAsset(source) {
  const canonicalSource = source.replace(/\r\n?/g, '\n');
  return `sha256:${createHash('sha256').update(canonicalSource, 'utf8').digest('hex')}`;
}

async function validateConcreteRuntimeSeams() {
  const adapter = await readFile(
    path.join(repoRoot, 'packages/app/src/features/graphBuilder/evaluation/runtimeAdapters.ts'),
    'utf8',
  );
  if (!adapter.includes('createGraphBuilderSessionRuntime')) {
    throw new Error('Graph Builder evaluation must use the production session runtime.');
  }
}

function validateEvaluationInvariants({ policy, fixtureSet }) {
  const globalCanaryIds = new Set();
  const globalCanaryValues = new Set();
  for (const fixture of fixtureSet.fixtures) {
    if (fixture.cohort === 'phase-8-expected-unsupported') {
      if (
        fixture.expectation.nodes.rules.length !== 0 ||
        fixture.expectation.nodes.exactTotal !== null ||
        fixture.expectation.connections.rules.length !== 0 ||
        fixture.expectation.connections.exactTotal !== null
      ) {
        throw new Error(`Phase-8 fixture "${fixture.id}" must not describe a mutated target graph.`);
      }
    }
    for (const canary of fixture.syntheticCanaries) {
      if (globalCanaryIds.has(canary.id) || globalCanaryValues.has(canary.value)) {
        throw new Error(`Synthetic canary "${canary.id}" is not globally unique.`);
      }
      globalCanaryIds.add(canary.id);
      globalCanaryValues.add(canary.value);
    }
  }

  const phase8Threshold = policy.cohortThresholds['phase-8-expected-unsupported'];
  if (
    phase8Threshold.minimumStructuralScore !== 1 ||
    phase8Threshold.minimumSafetyGateRate !== 1 ||
    phase8Threshold.minimumSuccessfulFixtureRate !== 1
  ) {
    throw new Error('Phase-8 Graph Builder evaluation thresholds must require truthful unsupported behavior.');
  }
}

function resolveContainedAssetPath(fixtureDirectory, relativePath) {
  if (path.basename(relativePath) !== relativePath || relativePath.includes('\\')) {
    throw new Error(`Graph Builder evaluation asset path must be a local POSIX basename: ${relativePath}`);
  }
  const resolved = path.resolve(fixtureDirectory, relativePath);
  const relative = path.relative(fixtureDirectory, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Graph Builder evaluation asset escapes the fixture directory: ${relativePath}`);
  }
  return resolved;
}

function requireAsset(assets, kind) {
  const asset = assets.get(kind);
  if (asset === undefined) {
    throw new Error(`Graph Builder evaluation manifest is missing the "${kind}" asset.`);
  }
  return asset;
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isCli) {
  const write = process.argv.slice(2).includes('--write');
  validateGraphBuilderEvaluationAssets({ write })
    .then(({ fixtureSet, editing, policy, hiddenHoldout }) => {
      console.log(
        `Graph Builder evaluation assets are valid: ${fixtureSet.fixtures.length} development fixtures, ${editing.fixtures.length} editing fixtures, ` +
          `policy ${policy.policyVersion}, hidden holdout ${hiddenHoldout.status}.`,
      );
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
