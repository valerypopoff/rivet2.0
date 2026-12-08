import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import {
  CI_INTEGRATION_CONTRACT,
  assertPackagedLifecycle,
} from '../deploy/studio-server/scripts/lib/ci-integration-validation.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const inputRoot = '/srv/rivet-private/image-publication';
export const minioImageId = 'sha256:9d668e47f1fc60ea49af4203deee87a657eb1aa0e2761fee2c7c2d1df282c880';
// Maintained mirror of the verified vendor bytes; the original Quay pin now
// rejects anonymous pulls. Runtime image-ID/version checks remain mandatory.
export const minioSourceImage =
  'ghcr.io/valerypopoff/rivet2.0-studio-server/qualification-minio@sha256:e4cfd69993796b860f18a72eee502c1f8a12f2e0ed00ee1b78ddc53dffa5146e';
const minioRelease = 'RELEASE.2025-04-22T22-12-26Z';

export function runPublicationCommand(program, args, options = {}) {
  const output = execFileSync(program, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 720000,
    ...options,
  });
  return output?.trim() ?? '';
}

export function publicationInputs(env) {
  assert.equal(env.GITHUB_REF, 'refs/heads/main', 'Publication requires main');
  assert.ok(
    ['workflow_dispatch', 'push', 'schedule'].includes(env.GITHUB_EVENT_NAME),
    'Publication requires a main build or explicit dispatch',
  );
  assert.match(env.GITHUB_SHA ?? '', /^[a-f0-9]{40}$/);
  assert.match(env.GITHUB_REPOSITORY ?? '', /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/);
  for (const key of ['GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT']) assert.match(env[key] ?? '', /^[1-9][0-9]*$/);
  for (const key of [
    'ACTOR_ARCHIVE_SHA256',
    'JANITOR_ARCHIVE_SHA256',
    'MINIO_ARCHIVE_SHA256',
    'JANITOR_RUNTIME_SHA256',
  ])
    assert.match(env[key] ?? '', /^[a-f0-9]{64}$/);
  assert.match(env.ACTOR_IMAGE_ID ?? '', /^sha256:[a-f0-9]{64}$/);
  assert.match(env.JANITOR_IMAGE_ID ?? '', /^sha256:[a-f0-9]{64}$/);
  return {
    sourceSha: env.GITHUB_SHA,
    namespace: `ghcr.io/${env.GITHUB_REPOSITORY.toLowerCase()}-studio-server`,
    tag: `${env.GITHUB_SHA}-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT}`,
    actorImageId: env.ACTOR_IMAGE_ID,
    actorArchiveSha256: env.ACTOR_ARCHIVE_SHA256,
    janitorImageId: env.JANITOR_IMAGE_ID,
    janitorArchiveSha256: env.JANITOR_ARCHIVE_SHA256,
    minioArchiveSha256: env.MINIO_ARCHIVE_SHA256,
  };
}

export async function verifyPublicationArchive(file, expectedHash) {
  assert.match(expectedHash, /^[a-f0-9]{64}$/);
  assert.ok((await fs.lstat(file)).isFile(), 'Publication archive must be a regular file, not a symlink');
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  assert.equal(digest.digest('hex'), expectedHash, 'Publication archive differs from reviewed bytes');
}

export async function preparePublicationOutput(root) {
  const output = path.join(root, 'artifacts/qualification-image-publication');
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.mkdir(output); // Never inherit a scan or publication receipt from an earlier attempt.
  return output;
}

async function scanPublicationArchive(archive, output, imageId) {
  runPublicationCommand(
    process.execPath,
    [
      path.join(root, 'scripts/ci/scan-container-images.mjs'),
      '--archive',
      archive,
      '--platform',
      'linux/amd64',
      '--output',
      output,
    ],
    { stdio: 'inherit' },
  );
  const assessment = JSON.parse(await fs.readFile(path.join(output, 'linux-amd64/assessment.json')));
  assert.equal(JSON.parse(await fs.readFile(path.join(output, 'result.json'))).passed, true);
  assert.equal(assessment.imageId, imageId);
  assert.equal(assessment.blockers.length, 0);
  return assessment;
}

export async function pushPublicationImage(id, repository, tag, { run = runPublicationCommand, wait = delay } = {}) {
  const identity = () => run('docker', ['image', 'inspect', tag, '--format', '{{.Id}}']);
  run('docker', ['tag', id, tag]);
  let response;
  for (let attempt = 0; attempt < 3; attempt++) {
    assert.equal(identity(), id, 'Publication tag changed before push');
    try {
      response = run('docker', ['push', tag]);
      break;
    } catch (error) {
      // Re-uploading the same content-addressed image is idempotent. Do not
      // retry authentication, timeouts or an unclassified publication error.
      if (error.status !== 1 || String(error.stderr ?? '').trim() !== 'unknown blob' || attempt === 2) throw error;
      await wait(1000 * (attempt + 1));
    }
  }
  const digest = /\bdigest: (sha256:[a-f0-9]{64})\b/.exec(response)?.[1];
  assert.ok(digest, 'Registry did not acknowledge an immutable image digest');
  assert.equal(identity(), id);
  const references = JSON.parse(run('docker', ['image', 'inspect', tag, '--format', '{{json .RepoDigests}}']));
  assert.ok(references.includes(`${repository}@${digest}`), 'Local registry receipt disagrees with push');
  return `${repository}@${digest}`;
}

export async function publishQualificationImages(env = process.env, { directory = inputRoot } = {}) {
  const input = publicationInputs(env);
  assert.equal(process.platform, 'linux');
  assert.ok(process.getuid() > 0, 'Use the non-root external runner');
  const run = runPublicationCommand;
  assert.equal(run('git', ['--no-replace-objects', 'rev-parse', 'HEAD']), input.sourceSha);
  assert.equal(
    run('git', [
      '--no-replace-objects',
      '-c',
      'core.fsmonitor=false',
      'status',
      '--porcelain',
      '--untracked-files=all',
    ]),
    '',
    'Publication checkout must be clean',
  );
  assert.equal(await fs.realpath(directory), directory, 'Publication input root cannot be redirected');
  const actorArchive = path.join(directory, 'actor.tar');
  const minioArchive = path.join(directory, 'minio.tar');
  const janitorArchive = path.join(directory, 'janitor.tar');
  await verifyPublicationArchive(actorArchive, input.actorArchiveSha256);
  await verifyPublicationArchive(minioArchive, input.minioArchiveSha256);
  await verifyPublicationArchive(janitorArchive, input.janitorArchiveSha256);
  for (const archive of [actorArchive, minioArchive, janitorArchive]) run('docker', ['load', '--input', archive]);
  const identity = (image) => run('docker', ['image', 'inspect', image, '--format', '{{.Id}}']);
  assert.equal(identity(input.actorImageId), input.actorImageId);
  assert.equal(identity(input.janitorImageId), input.janitorImageId);
  assert.equal(identity(minioImageId), minioImageId);
  run('docker', [
    'run',
    '--rm',
    '--pull=never',
    '--network=none',
    '--entrypoint',
    'node',
    input.actorImageId,
    '--input-type=module',
    '-e',
    'import {verifyActorSource} from "/app/deploy/studio-server/images/qualification/verify-source.mjs"; await verifyActorSource("/app",process.argv[1]);',
    input.sourceSha,
  ]);
  assert.ok(
    run('docker', ['run', '--rm', '--pull=never', '--network=none', minioImageId, '--version']).includes(minioRelease),
  );
  const output = await preparePublicationOutput(root);
  const assessment = await scanPublicationArchive(actorArchive, path.join(output, 'actor-scan'), input.actorImageId);
  const janitorAssessment = await scanPublicationArchive(
    janitorArchive,
    path.join(output, 'janitor-scan'),
    input.janitorImageId,
  );
  // The private input directory is administrator-owned. Recheck after scanning
  // so changed archives cannot inherit the earlier source/hash admission.
  await verifyPublicationArchive(actorArchive, input.actorArchiveSha256);
  await verifyPublicationArchive(minioArchive, input.minioArchiveSha256);
  await verifyPublicationArchive(janitorArchive, input.janitorArchiveSha256);
  const publish = (id, name) => {
    const repository = `${input.namespace}/${name}`;
    const tag = `${repository}:${input.tag}`;
    return pushPublicationImage(id, repository, tag);
  };
  const receipt = {
    protocol: 1,
    validationContract: CI_INTEGRATION_CONTRACT,
    packagedLifecycle: assertPackagedLifecycle(
      JSON.parse(
        run('docker', [
          'run',
          '--rm',
          '--pull=never',
          '--network=none',
          '--entrypoint',
          'node',
          input.actorImageId,
          '-e',
          'process.stdout.write(require("node:fs").readFileSync("/app/artifacts/packaged-lifecycle.json"))',
        ]),
      ),
      input.sourceSha,
    ),
    sourceSha: input.sourceSha,
    publishedAt: new Date().toISOString(),
    runId: env.GITHUB_RUN_ID,
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT),
    actor: {
      image: await publish(input.actorImageId, 'qualification'),
      imageId: input.actorImageId,
      archiveSha256: input.actorArchiveSha256,
      scannerImage: assessment.scannerImage,
      database: assessment.database,
    },
    janitor: {
      runtimeSha256: env.JANITOR_RUNTIME_SHA256,
      image: await publish(input.janitorImageId, 'qualification-janitor'),
      imageId: input.janitorImageId,
      archiveSha256: input.janitorArchiveSha256,
      scannerImage: janitorAssessment.scannerImage,
      database: janitorAssessment.database,
    },
    minio: {
      image: await publish(minioImageId, 'qualification-minio'),
      imageId: minioImageId,
      archiveSha256: input.minioArchiveSha256,
      release: minioRelease,
      upstream: 'quay.io/minio/minio@sha256:a1ea29fa28355559ef137d71fc570e508a214ec84ff8083e39bc5428980b015e',
      source: `https://github.com/minio/minio/tree/${minioRelease}`,
    },
  };
  await fs.writeFile(path.join(output, 'publication.json'), JSON.stringify(receipt, null, 2), {
    flag: 'wx',
    mode: 0o600,
  });
  console.log(JSON.stringify(receipt));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await publishQualificationImages();
