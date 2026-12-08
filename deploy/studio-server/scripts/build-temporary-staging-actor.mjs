import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { actorSparsePatterns, verifyActorSource } from '../images/qualification/verify-source.mjs';
import { qualificationBuildArgs } from '../../../scripts/ci/qualification-build-cache.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
export async function prepareTemporaryActorContext(source, sha, context) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  // A clean working tree does not cover Git metadata. Never copy the host's
  // template files or execute its hooks while assembling the image context.
  const template = path.join(context, 'empty-git-template');
  await fs.mkdir(template, { mode: 0o700 });
  const git = (args, options) =>
    execFileSync(
      'git',
      ['--no-replace-objects', '-c', `core.hooksPath=${template}`, '-c', 'core.fsmonitor=false', ...args],
      options,
    );
  await verifyActorSource(source, sha);
  const checkout = path.join(context, 'source');
  // The context is consumed on Linux even when prepared on Windows. Do not let
  // the control host's autocrlf preference rewrite the exact committed bytes.
  git(
    [
      'clone',
      `--template=${template}`,
      '--config',
      'core.autocrlf=false',
      '--no-local',
      '--depth',
      '1',
      pathToFileURL(source).href,
      checkout,
    ],
    { stdio: 'pipe' },
  );
  git(['checkout', '--detach', sha], { cwd: checkout, stdio: 'pipe' });
  git(['config', '--remove-section', 'remote.origin'], { cwd: checkout, stdio: 'pipe' });
  // Keep the original commit/tree identity, but do not ship a native desktop
  // backend as part of the server test actor. No source file is edited.
  git(['sparse-checkout', 'init', '--no-cone', '--no-sparse-index'], { cwd: checkout, stdio: 'pipe' });
  git(['sparse-checkout', 'set', '--no-cone', ...actorSparsePatterns], { cwd: checkout, stdio: 'pipe' });
  await verifyActorSource(checkout, sha);
  assert.equal(git(['rev-list', '--count', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim(), '1');
  await fs.copyFile(
    path.join(checkout, 'deploy/studio-server/images/qualification/Dockerfile'),
    path.join(context, 'Dockerfile'),
  );
}
export async function buildTemporaryStagingActor(sha, tag) {
  assert.match(tag ?? '', /^[a-z0-9./_-]+:[a-zA-Z0-9._-]+$/);
  const context = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-actor-build-'));
  try {
    await prepareTemporaryActorContext(root, sha, context);
    const result = spawnSync(
      'docker',
      qualificationBuildArgs('actor', [
        '--platform=linux/amd64',
        '--build-arg',
        `SOURCE_SHA=${sha}`,
        '--tag',
        tag,
        context,
      ]),
      { stdio: 'inherit' },
    );
    assert.equal(result.status, 0, 'Qualification actor build failed');
    console.log('Local actor built. Inspect/publish separately and pin its registry digest before staging admission.');
  } finally {
    assert.equal(path.dirname(context), path.resolve(os.tmpdir()));
    assert.ok(path.basename(context).startsWith('rivet-actor-build-'));
    await fs.rm(context, { recursive: true, force: true });
  }
}
// The local CLI must exercise the same fresh OS/library scan as publication.
// CI imports the build function and performs its own scan before publication.
async function scanTemporaryStagingActor(sha, tag) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert.match(tag ?? '', /^[a-z0-9./_-]+:[a-zA-Z0-9._-]+$/);
  const image = execFileSync('docker', ['image', 'inspect', tag, '--format', '{{.Id}}'], {
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  }).trim();
  assert.match(image, /^sha256:[a-f0-9]{64}$/);
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-actor-scan-'));
  const output = path.join(root, 'artifacts', `actor-security-${sha.slice(0, 9)}-${randomUUID()}`);
  try {
    const archive = path.join(temporary, 'actor.tar');
    execFileSync('docker', ['save', '--output', archive, image], {
      stdio: 'inherit',
      timeout: 720000,
      windowsHide: true,
    });
    await fs.mkdir(path.dirname(output), { recursive: true });
    await fs.writeFile(output + '.source.json', JSON.stringify({ localDiagnosticOnly: true, sourceSha: sha, image }), {
      flag: 'wx',
    });
    console.log(`Local actor security evidence: ${output}`);
    const result = spawnSync(
      process.execPath,
      [
        path.join(root, 'scripts/ci/scan-container-images.mjs'),
        '--archive',
        archive,
        '--platform',
        'linux/amd64',
        '--output',
        output,
        '--cache',
        path.join(temporary, 'fresh-cache'),
      ],
      { stdio: 'inherit' },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, `Local actor security scan failed; inspect ${output}`);
    return output;
  } finally {
    assert.equal(path.dirname(temporary), path.resolve(os.tmpdir()));
    assert.ok(path.basename(temporary).startsWith('rivet-actor-scan-'));
    await fs.rm(temporary, { recursive: true, force: true });
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [sha, tag] = process.argv.slice(2);
  await buildTemporaryStagingActor(sha, tag);
  await scanTemporaryStagingActor(sha, tag);
}
