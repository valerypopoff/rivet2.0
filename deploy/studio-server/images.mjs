import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const services = ['proxy', 'web', 'api', 'executor'];
const namespace = 'ghcr.io/valerypopoff/rivet2.0-studio-server';
export const shaPattern = /^[a-f0-9]{40}$/;

export function validateImages(manifest, sha) {
  assert.match(sha ?? '', shaPattern, 'Use a full lowercase commit SHA');
  assert.equal(manifest.formatVersion, 1, 'Unsupported images.json');
  assert.equal(manifest.sha, sha, 'Images belong to another commit');
  assert.ok(
    Number.isInteger(manifest.schema?.current) && manifest.schema.current > 0,
    'Missing application schema version',
  );
  assert.ok(
    Number.isInteger(manifest.schema.rollbackMinimum) &&
      manifest.schema.rollbackMinimum > 0 &&
      manifest.schema.rollbackMinimum <= manifest.schema.current,
    'Invalid schema rollback floor',
  );
  assert.deepEqual(Object.keys(manifest.images ?? {}).sort(), [...services].sort(), 'Expected four service images');
  for (const service of services) {
    assert.equal(manifest.images[service].repository, `${namespace}/${service}`, 'Unexpected image repository');
    assert.match(manifest.images[service].digest ?? '', /^sha256:[a-f0-9]{64}$/, `Missing ${service} digest`);
  }
  return manifest;
}

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });

// Only the newest main run for the candidate counts. Filtering for success
// in the API would hide a newer failing or incomplete rerun.
function successfulMainRun(workflow, sha, repository, command) {
  const { workflow_runs: runs } = JSON.parse(
    command('api', `repos/${repository}/actions/workflows/${workflow}/runs?head_sha=${sha}&branch=main&per_page=100`),
  );
  const run = runs
    .filter(
      (candidate) =>
        candidate.head_sha === sha &&
        candidate.head_branch === 'main' &&
        candidate.path === `.github/workflows/${workflow}` &&
        candidate.head_repository?.full_name === repository &&
        ['push', 'workflow_dispatch'].includes(candidate.event),
    )
    .sort((a, b) => b.id - a.id)[0];
  assert.ok(
    run?.status === 'completed' && run.conclusion === 'success' && Number.isSafeInteger(run.id),
    `No successful main ${workflow} run for ${sha}. Check the latest run before deploying.`,
  );
  return run;
}

export function resolveImages(sha, output, { repository = process.env.GITHUB_REPOSITORY, command = gh } = {}) {
  assert.match(sha ?? '', shaPattern, 'Use a full lowercase commit SHA');
  assert.match(repository ?? '', /^[\w.-]+\/[\w.-]+$/, 'GITHUB_REPOSITORY is required');
  successfulMainRun('build.yml', sha, repository, command);
  const run = successfulMainRun('studio-server-images.yml', sha, repository, command);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-images-'));
  try {
    command(
      'run',
      'download',
      String(run.id),
      '--repo',
      repository,
      '--name',
      `studio-server-images-${sha}`,
      '--dir',
      folder,
    );
    const manifest = validateImages(JSON.parse(fs.readFileSync(path.join(folder, 'images.json'), 'utf8')), sha);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`);
    return manifest;
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, sha, output] = process.argv.slice(2);
  if (command === 'resolve') resolveImages(sha, path.resolve(output));
  else if (command === 'combine') {
    const images = Object.fromEntries(
      services.map((service) => [service, JSON.parse(fs.readFileSync(`artifacts/images/${service}.json`, 'utf8'))]),
    );
    const source = fs.readFileSync(
      'packages/studio-server-api/src/routes/workflows/managed/schema-migrations.ts',
      'utf8',
    );
    const schema = {
      current: Number(source.match(/export const CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION = (\d+);/)?.[1]),
      rollbackMinimum: Number(
        source.match(/export const MINIMUM_ROLLBACK_COMPATIBLE_MANAGED_WORKFLOW_SCHEMA_VERSION = (\d+);/)?.[1],
      ),
    };
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(
      output,
      `${JSON.stringify(validateImages({ formatVersion: 1, sha, images, schema }, sha), null, 2)}\n`,
    );
  } else throw Error('Usage: images.mjs resolve|combine <sha> <output>');
}
