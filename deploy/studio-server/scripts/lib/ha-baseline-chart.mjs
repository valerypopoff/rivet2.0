import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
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

const chartPacketLimit = 512 * 1024;
const chartPrefix = 'deploy/studio-server/helm';

/** The hosted coordinator has Git history; its offline actor deliberately does not.
 * Transfer only the already verified predecessor chart, never Git credentials. */
export async function packageHaBaselineChart(options) {
  const directory = await materializeHaBaselineChart(options);
  const files = Object.create(null);
  let bytes = 0;
  async function walk(relative = '') {
    for (const entry of await fs.readdir(path.join(directory, relative), { withFileTypes: true })) {
      const name = path.posix.join(relative, entry.name);
      assert.ok(!entry.isSymbolicLink(), 'Predecessor chart cannot contain links');
      if (entry.isDirectory()) await walk(name);
      else {
        assert.ok(entry.isFile(), 'Predecessor chart must contain regular files');
        const stat = await fs.stat(path.join(directory, name));
        assert.ok(bytes + stat.size <= chartPacketLimit, 'Predecessor chart exceeds transfer bounds');
        const contents = await fs.readFile(path.join(directory, name));
        bytes += contents.length;
        assert.ok(
          bytes <= chartPacketLimit && Object.keys(files).length < 512,
          'Predecessor chart exceeds transfer bounds',
        );
        files[name] = contents.toString('base64');
      }
    }
  }
  await walk();
  return { formatVersion: 1, files };
}

/** Recheck the manifest's full chart digest before an offline actor can render it. */
export async function restoreHaBaselineChart({ packet, manifest, artifactsDir }) {
  const release = assertStudioServerReleaseManifest(manifest, { requirePromoted: true });
  assert.deepEqual(Object.keys(packet).sort(), ['files', 'formatVersion']);
  assert.equal(packet.formatVersion, 1);
  assert.ok(packet.files && typeof packet.files === 'object' && !Array.isArray(packet.files));
  const entries = Object.entries(packet.files);
  assert.ok(entries.length > 0 && entries.length <= 512, 'Invalid predecessor chart inventory');
  let bytes = 0;
  const checked = entries.map(([name, encoded]) => {
    assert.match(name, /^[\w./-]+$/);
    assert.ok(
      !name.startsWith('/') && !name.split('/').some((part) => !part || part === '.' || part === '..'),
      'Invalid predecessor chart path',
    );
    assert.equal(typeof encoded, 'string');
    assert.ok(encoded.length <= Math.ceil(chartPacketLimit / 3) * 4, 'Predecessor chart exceeds transfer bounds');
    const contents = Buffer.from(encoded, 'base64');
    assert.equal(contents.toString('base64'), encoded, 'Invalid predecessor chart encoding');
    bytes += contents.length;
    assert.ok(bytes <= chartPacketLimit, 'Predecessor chart exceeds transfer bounds');
    return [name, contents];
  });
  await fs.mkdir(artifactsDir, { recursive: true });
  const isolatedRoot = await fs.mkdtemp(path.join(artifactsDir, 'predecessor-chart-'));
  const directory = path.join(isolatedRoot, chartPrefix);
  for (const [name, contents] of checked) {
    const file = path.join(directory, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, contents, { flag: 'wx' });
  }
  assertReleaseManifestMatchesCurrentChart(release, isolatedRoot);
  return directory;
}
