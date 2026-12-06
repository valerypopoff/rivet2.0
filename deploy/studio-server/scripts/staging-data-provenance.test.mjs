import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { stagingDataMetadata } from './lib/staging-data-provenance.mjs';

async function collect({
  extraPage = false,
  columns = { workflow_id: 'fixture', project_blob_key: 'project', secret: 'not-for-diagnostics' },
} = {}) {
  const commands = [],
    require = createRequire(import.meta.url);
  let output,
    ended = false,
    destroyed = false;
  class Client {
    async connect() {}
    async end() {
      ended = true;
    }
    async query(sql) {
      commands.push(sql);
      if (sql.includes('FROM pg_tables')) return { rows: [{ tablename: 'workflows' }] };
      if (sql.startsWith('SELECT to_jsonb')) return { rows: [{ row: columns }] };
      return { rows: [] };
    }
  }
  class ListBucketsCommand {}
  class ListObjectsV2Command {
    constructor(input) {
      this.input = input;
    }
  }
  class S3Client {
    destroy() {
      destroyed = true;
    }
    async send(command) {
      if (command instanceof ListBucketsCommand) return { Buckets: [{ Name: 'rivet-release-gate' }] };
      return {
        Contents: [{ Key: 'project', Size: 1, ETag: 'etag' }],
        IsTruncated: extraPage,
        ...(extraPage ? { NextContinuationToken: 'repeated' } : {}),
      };
    }
  }
  const run = vm.runInNewContext(`(${stagingDataMetadata.toString()})()`, {
    require: (name) =>
      name === 'pg'
        ? { Client }
        : name === '@aws-sdk/client-s3'
          ? { S3Client, ListBucketsCommand, ListObjectsV2Command }
          : require(name),
    process: {
      env: {
        RIVET_DEPLOYMENT_DATABASE_HOST: 'release-gate-postgres',
        RIVET_DEPLOYMENT_DATABASE_NAME: 'rivet',
        RIVET_DEPLOYMENT_STORAGE_ENDPOINT: 'http://release-gate-minio:9000',
        RIVET_DEPLOYMENT_STORAGE_BUCKET: 'rivet-release-gate',
      },
    },
    URL,
    Buffer,
    AbortSignal,
    console: {
      log: (value) => {
        output = value;
      },
    },
  });
  return { run, commands, output: () => output, closed: () => ended && destroyed };
}
test('the actual serialized backend reader uses a read-only transaction and returns no row values or credentials', async () => {
  const f = await collect();
  await f.run;
  assert.equal(f.commands[0], 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(f.commands.at(-1), 'ROLLBACK');
  assert.ok(f.commands.every((s) => /^(SELECT|BEGIN|SET LOCAL|ROLLBACK)/.test(s)));
  assert.ok(!f.output().includes('not-for-diagnostics'));
  assert.deepEqual(JSON.parse(f.output()).tables.workflows[0].objects, ['project']);
  assert.ok(f.closed());
});
test('a repeated object page fails closed and both readers are closed', async () => {
  const f = await collect({ extraPage: true });
  await assert.rejects(f.run);
  assert.equal(f.output(), undefined);
  assert.ok(f.closed());
});
