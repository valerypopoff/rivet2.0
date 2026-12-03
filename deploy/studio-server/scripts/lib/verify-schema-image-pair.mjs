import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertProbedSchemaTransition,
  readSchemaRepositoryReceipt,
  schemaJobDeadline,
} from './schema-compatibility-probe.mjs';

/** Optional local exact-image check on the schema gate's disposable PostgreSQL.
 * No registry pulls, cloud credentials or caller-provided database are accepted.
 * Module mounts are diagnostic source-built checks, never exact-image evidence. */
export async function verifySchemaImagePair(docker, postgresId, env = process.env, versions = { from: 17, to: 18 }) {
  const images = [env.RIVET_SCHEMA_PREDECESSOR_IMAGE, env.RIVET_SCHEMA_CANDIDATE_IMAGE];
  const requireExact = env.RIVET_SCHEMA_REQUIRE_EXACT_IMAGES === '1';
  if (images.every((i) => !i) && !requireExact) return;
  if (requireExact)
    assert.ok(
      !env.RIVET_SCHEMA_PREDECESSOR_MODULES && !env.RIVET_SCHEMA_CANDIDATE_MODULES,
      'Exact-image qualification does not accept source overlays',
    );
  assert.ok(
    images.every((i) => /^(?:sha256:)?[a-f0-9]{12,64}$/.test(i ?? '')),
    'Use two immutable locally cached image IDs',
  );
  const previousModules = env.RIVET_SCHEMA_PREDECESSOR_MODULES;
  const from =
    env.RIVET_SCHEMA_PREDECESSOR_VERSION === undefined
      ? versions.from ??
        Number(
          docker(
            'run',
            '--rm',
            '--pull',
            'never',
            '--network',
            'none',
            '--entrypoint',
            'node',
            ...(previousModules
              ? [
                  '--mount',
                  `type=bind,src=${path.resolve(previousModules)},dst=/app/packages/studio-server-api/dist,readonly`,
                ]
              : []),
            images[0],
            '--input-type=module',
            '-e',
            "import {CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION as v} from '/app/packages/studio-server-api/dist/studio-server-api/src/routes/workflows/managed/schema-migrations.js'; console.log(v);",
          ),
        )
      : Number(env.RIVET_SCHEMA_PREDECESSOR_VERSION);
  assertProbedSchemaTransition(from, versions.to);
  const runId = randomUUID().replaceAll('-', ''),
    network = `rivet-schema-${runId}`;
  const root = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
  const ids = [];
  let networkId;
  let connected = false;
  let primary;
  try {
    networkId = docker('network', 'create', '--internal', network);
    docker('network', 'connect', '--alias', 'release-gate-postgres', networkId, postgresId);
    connected = true;
    const jobDeadline = schemaJobDeadline();
    for (const [i, role] of ['previous', 'candidate'].entries()) {
      const mounts = [
        '--mount',
        `type=bind,src=${path.join(root, 'deploy/studio-server/scripts/fixtures/schema-compatibility-worker.mjs')},dst=/probe/worker.mjs,readonly`,
        '--mount',
        `type=bind,src=${path.join(root, 'deploy/studio-server/scripts/lib/schema-compatibility-probe.mjs')},dst=/probe/schema-compatibility-probe.mjs,readonly`,
      ];
      const modules = env[i === 0 ? 'RIVET_SCHEMA_PREDECESSOR_MODULES' : 'RIVET_SCHEMA_CANDIDATE_MODULES'];
      if (modules)
        mounts.push(
          '--mount',
          `type=bind,src=${path.resolve(modules)},dst=/app/packages/studio-server-api/dist,readonly`,
        );
      ids.push(
        docker(
          'create',
          '--pull',
          'never',
          '--network',
          networkId,
          '--entrypoint',
          'node',
          ...mounts,
          '-e',
          'RIVET_SCHEMA_COMPATIBILITY_FIXTURE=isolated',
          '-e',
          `RIVET_SCHEMA_PROBE_ROLE=${role}`,
          '-e',
          `RIVET_SCHEMA_PROBE_ID=${runId}`,
          '-e',
          `RIVET_SCHEMA_JOB_DEADLINE=${jobDeadline}`,
          '-e',
          `RIVET_SCHEMA_PROBE_VERSION=${i === 0 ? from : versions.to}`,
          '-e',
          `RIVET_SCHEMA_PROBE_TARGET=${versions.to}`,
          '-e',
          `RIVET_SCHEMA_PROBE_DATABASE=${versions.database ?? 'rivet_rolling_schema_check'}`,
          '-e',
          `RIVET_SCHEMA_PROBE_USER=${versions.user ?? 'postgres'}`,
          images[i],
          '/probe/worker.mjs',
        ),
      );
    }
    const results = await Promise.allSettled(
      ids.map(
        (id) =>
          new Promise((resolve, reject) => {
            const child = spawn('docker', ['start', '--attach', id], {
              windowsHide: true,
              stdio: ['ignore', 'pipe', 'pipe'],
            });
            let output = '';
            const timer = setTimeout(
              () => {
                child.kill();
                reject(Error('Schema image fixture exceeded its deadline'));
              },
              Math.max(1, jobDeadline + 10_000 - Date.now()),
            );
            child.stdout.on('data', (b) => {
              output += b;
            });
            child.stderr.on('data', (b) => {
              output += b;
            });
            child.on('error', (e) => {
              clearTimeout(timer);
              reject(e);
            });
            child.on('close', (code) => {
              clearTimeout(timer);
              code === 0 ? resolve(output) : reject(Error(`Schema image worker failed: ${output.slice(-4000)}`));
            });
          }),
      ),
    );
    for (const [index, result] of results.entries()) {
      if (result.status === 'rejected') throw result.reason;
      readSchemaRepositoryReceipt(result.value, {
        role: index === 0 ? 'previous' : 'candidate',
        version: index === 0 ? from : versions.to,
        runId,
      });
    }
    console.log(
      `Schema repositories: historical ${from} / candidate ${versions.to} mixed writes and cross-reads passed` +
        (env.RIVET_SCHEMA_PREDECESSOR_MODULES || env.RIVET_SCHEMA_CANDIDATE_MODULES
          ? ' (source overlays; not release-image qualification).'
          : ' (cached exact images).'),
    );
  } catch (error) {
    primary = error;
    throw error;
  } finally {
    const failures = [];
    const cleanup = (...args) => {
      try {
        docker(...args);
      } catch (error) {
        failures.push(error);
      }
    };
    for (const id of ids) cleanup('rm', '-f', '-v', id);
    if (networkId) {
      if (connected) cleanup('network', 'disconnect', networkId, postgresId);
      cleanup('network', 'rm', networkId);
    }
    if (failures.length)
      throw new AggregateError(
        primary ? [primary, ...failures] : failures,
        'Exact local schema fixture cleanup is incomplete',
      );
  }
}
