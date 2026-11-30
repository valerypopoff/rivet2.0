import fs from 'node:fs/promises';
import path from 'node:path';
import { runManagedGateCommand as run } from './managed-gate-command.mjs';
import {
  assertReleaseManifestMatchesCurrentChart,
  assertStudioServerReleaseManifest,
} from './studio-server-release-manifest.mjs';

/** An old image must start with its own verified chart, before the candidate chart replaces it. */
export async function materializeHaBaselineChart({ rootDir, artifactsDir, manifest }) {
  const release = assertStudioServerReleaseManifest(manifest, { requirePromoted: true });
  const git = (args, options = {}) =>
    run('git', ['--no-replace-objects', '-c', 'core.fsmonitor=false', ...args], {
      cwd: rootDir,
      capture: true,
      signal: AbortSignal.timeout(60_000),
      ...options,
    });
  const sha = release.source.sha;
  if ((await git(['cat-file', '-e', `${sha}^{commit}`], { allowFailure: true })).exitCode !== 0) {
    await git(['fetch', '--no-tags', '--depth=1', 'origin', sha]);
  }
  const prefix = 'deploy/studio-server/helm/';
  const inventory = (await git(['ls-tree', '-rz', '--full-tree', sha, '--', prefix])).stdout
    .split('\0')
    .filter(Boolean);
  if (!inventory.length || inventory.length > 512) throw Error('Invalid predecessor chart inventory.');
  for (const entry of inventory) {
    const match = /^(100644|100755) blob [a-f0-9]{40}\t(deploy\/studio-server\/helm\/[\w./-]+)$/.exec(entry);
    if (!match || match[2].split('/').some((part) => part === '.' || part === '..')) {
      throw Error('Predecessor chart must contain only regular files within its chart directory.');
    }
  }
  await fs.mkdir(artifactsDir, { recursive: true });
  const isolatedRoot = await fs.mkdtemp(path.join(artifactsDir, 'predecessor-chart-'));
  const archive = path.join(isolatedRoot, 'chart.tar');
  await git(['archive', '--format=tar', `--output=${archive}`, sha, prefix]);
  await run('tar', ['-xf', archive, '-C', isolatedRoot], {
    capture: true,
    signal: AbortSignal.timeout(60_000),
  });
  assertReleaseManifestMatchesCurrentChart(release, isolatedRoot);
  return path.join(isolatedRoot, prefix);
}
