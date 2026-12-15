import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { withAsyncDeadline } from './helpers/workflow-async-process.js';
import { createDeferred } from './helpers/managed-backend-harness.js';

import { createManagedWorkflowQueries } from '../routes/workflows/managed/db.js';
import { MANAGED_WORKFLOW_SCHEMA_SQL } from '../routes/workflows/managed/schema.js';
import { createManagedWorkflowContext } from '../routes/workflows/managed/context.js';
import type { ManagedWorkflowBlobStore } from '../routes/workflows/managed/blob-store.js';

function createExecutionLookupRow() {
  return {
    lookup_name: 'public-live',
    endpoint_workflow_id: 'workflow-a',
    workflow_id: 'workflow-a',
    name: 'Main',
    file_name: 'Main.rivet-project',
    relative_path: 'Main.rivet-project',
    folder_relative_path: '',
    updated_at: new Date().toISOString(),
    current_draft_revision_id: 'draft-revision',
    published_revision_id: 'published-revision',
    published_version_id: 'published-version',
    endpoint_name: 'latest-only',
    published_endpoint_name: 'public-live',
    last_published_at: new Date().toISOString(),
    revision_id: 'resolved-revision',
    revision_workflow_id: 'workflow-a',
    created_at: '2026-01-01T00:00:00.000Z',
    project_blob_key: 'project-blob',
    dataset_blob_key: null,
    stats_graph_count: 1,
    stats_total_node_count: 2,
    stats_web_app_count: 1,
    revision_created_at: new Date().toISOString(),
    ui_graph_id: 'ui-graph-a',
    allowed_emails: ['user@example.com'],
    web_app_id: 'web-app-a',
    app_id: 'web-app-a',
  };
}

function createExecutionLookupPool() {
  const queries: Array<{ text: string; name?: string; params: unknown[] }> = [];
  const row = createExecutionLookupRow();

  const pool = {
    async query(sql: string | { name: string; text: string }, params: unknown[] = []) {
      queries.push({ ...(typeof sql === 'string' ? { text: sql } : sql), params });
      return { rows: [row] };
    },
  } as unknown as Pool;

  return { pool, queries };
}

test('managed folder move SQL escapes wildcard characters in prefix LIKE patterns', () => {
  assert.ok(
    MANAGED_WORKFLOW_SCHEMA_SQL.includes('DROP FUNCTION IF EXISTS move_managed_workflow_folder(TEXT, TEXT, TEXT, TEXT);'),
  );
  assert.ok(
    MANAGED_WORKFLOW_SCHEMA_SQL.includes('CREATE FUNCTION move_managed_workflow_folder('),
  );
  assert.equal(MANAGED_WORKFLOW_SCHEMA_SQL.includes('CREATE OR REPLACE FUNCTION move_managed_workflow_folder('), false);
  assert.ok(
    MANAGED_WORKFLOW_SCHEMA_SQL.includes(
      String.raw`source_prefix_pattern TEXT := replace(replace(replace(source_relative_path, '\', '\\'), '%', '\%'), '_', '\_') || '/%';`,
    ),
  );
  assert.ok(
    MANAGED_WORKFLOW_SCHEMA_SQL.includes(
      String.raw`temporary_prefix_pattern TEXT := replace(replace(replace(temporary_prefix, '\', '\\'), '%', '\%'), '_', '\_') || '/%';`,
    ),
  );

  const sourceEscapeMatches = MANAGED_WORKFLOW_SCHEMA_SQL.match(/LIKE source_prefix_pattern ESCAPE '\\'/g) ?? [];
  const temporaryEscapeMatches = MANAGED_WORKFLOW_SCHEMA_SQL.match(/LIKE temporary_prefix_pattern ESCAPE '\\'/g) ?? [];

  assert.ok(sourceEscapeMatches.length >= 2, `Expected source prefix LIKE clauses to use ESCAPE, found ${sourceEscapeMatches.length}`);
  assert.ok(
    temporaryEscapeMatches.length >= 2,
    `Expected temporary prefix LIKE clauses to use ESCAPE, found ${temporaryEscapeMatches.length}`,
  );
});

test('managed schema keeps published version history physically tied to workflow revisions', () => {
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('published_version_id TEXT NULL'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('ALTER TABLE workflows ADD COLUMN IF NOT EXISTS published_version_id TEXT NULL;'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS workflow_published_versions'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('stats_graph_count INTEGER NULL'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('ALTER TABLE workflow_revisions ADD COLUMN IF NOT EXISTS stats_graph_count INTEGER NULL;'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('ALTER TABLE workflow_revisions ADD COLUMN IF NOT EXISTS stats_total_node_count INTEGER NULL;'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('ALTER TABLE workflow_revisions ADD COLUMN IF NOT EXISTS stats_web_app_count INTEGER NULL;'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('is_starred BOOLEAN NOT NULL DEFAULT FALSE'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('ALTER TABLE workflow_published_versions ADD COLUMN IF NOT EXISTS is_starred BOOLEAN NOT NULL DEFAULT FALSE;'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes("comment TEXT NOT NULL DEFAULT ''"));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes("ALTER TABLE workflow_published_versions ADD COLUMN IF NOT EXISTS comment TEXT NOT NULL DEFAULT '';"));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('FOREIGN KEY (workflow_id) REFERENCES workflows(workflow_id) ON DELETE CASCADE'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('FOREIGN KEY (revision_id) REFERENCES workflow_revisions(revision_id) ON DELETE CASCADE'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('workflow_published_versions_workflow_id_published_at_idx'));
});

test('managed schema keeps web app publications tied to immutable workflow revisions', () => {
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS workflow_web_apps'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('ui_graph_id TEXT NOT NULL'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('slug_lookup_name TEXT NOT NULL UNIQUE'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes("allowed_emails TEXT[] NOT NULL DEFAULT '{}'"));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes("ALTER TABLE workflow_web_apps ADD COLUMN IF NOT EXISTS allowed_emails TEXT[] NOT NULL DEFAULT '{}';"));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('FOREIGN KEY (workflow_id) REFERENCES workflows(workflow_id) ON DELETE CASCADE'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('FOREIGN KEY (revision_id) REFERENCES workflow_revisions(revision_id) ON DELETE CASCADE'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('UNIQUE (workflow_id, ui_graph_id)'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('workflow_web_apps_workflow_id_idx'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('workflow_web_apps_revision_id_idx'));
});

test('managed schema persists resumable web app action runs separately from recordings', () => {
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS web_app_action_runs'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('UNIQUE (owner_scope, request_id)'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('lease_id TEXT NOT NULL'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('lease_expires_at TIMESTAMPTZ NOT NULL'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('CREATE INDEX IF NOT EXISTS web_app_action_runs_lease_idx'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS web_app_action_run_events'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('PRIMARY KEY (run_id, sequence)'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS web_app_action_cancel_commands'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('web_app_action_cancel_commands_pending_idx'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('ON DELETE CASCADE'));
});

test('managed schema persists shared LLM Profile health with project-scoped administration', () => {
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS llm_profile_health'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('key TEXT PRIMARY KEY'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('project_id TEXT NULL'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('entry_json JSONB NULL'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('ALTER TABLE llm_profile_health'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('ADD COLUMN IF NOT EXISTS project_id TEXT NULL'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('llm_profile_health_project_id_idx'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('llm_profile_health_updated_at_idx'));
});

test('managed schema persists the instance evaluation library and idempotent imports', () => {
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS evaluation_library'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('singleton_key BOOLEAN PRIMARY KEY DEFAULT TRUE'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('revision BIGINT NOT NULL'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('library_json JSONB NOT NULL'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS evaluation_library_imports'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('source_fingerprint TEXT PRIMARY KEY'));
});
test('managed recording schema supports endpoint-scoped retention scans', () => {
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('workflow_recordings_endpoint_created_at_idx'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('ON workflow_recordings(workflow_id,'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('LOWER(BTRIM(endpoint_name_at_execution))'));
  assert.ok(MANAGED_WORKFLOW_SCHEMA_SQL.includes('created_at DESC, recording_id DESC'));
});

test('managed published execution lookup uses published endpoint rows and the published revision join', async () => {
  const { pool, queries } = createExecutionLookupPool();
  const managedQueries = createManagedWorkflowQueries(pool);

  const result = await managedQueries.resolveExecutionPointerFromDatabase(pool, 'published', 'public-live');

  assert.ok(result);
  assert.equal(result.pointer.workflowId, 'workflow-a');
  assert.equal(result.revision.created_at, '2026-01-01T00:00:00.000Z');
  assert.equal(result.pointer.relativePath, 'Main.rivet-project');
  assert.equal(result.pointer.revisionId, 'resolved-revision');
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0]?.params, ['public-live']);
  assert.ok(queries[0]?.name);

  const normalizedSql = queries[0]!.text.replace(/\s+/g, ' ').trim();
  assert.match(normalizedSql, /JOIN workflow_revisions r ON r\.revision_id = w\.published_revision_id/);
  assert.match(normalizedSql, /WHERE e\.lookup_name = \$1 AND e\.is_published = TRUE$/);
});

test('a lost prepared statement falls back to fresh unnamed reads without masking other failures', async () => {
  for (const code of ['26000', '42P05', '42501']) {
    const calls: Array<[string, string]> = [];
    const error = Object.assign(new Error('lookup failed'), { code });
    const pool = {
      async query(sql: string | { name: string }, [endpoint]: [string]) {
        calls.push([typeof sql, endpoint]);
        if (typeof sql !== 'string') throw error;
        return { rows: [] };
      },
    } as unknown as Pool;
    const db = createManagedWorkflowQueries(pool);
    const lookup = (name: string) => db.resolveExecutionPointerFromDatabase(pool, 'published', name, true);
    if (code === '42501') {
      await assert.rejects(lookup('a'), (failure) => failure === error);
      assert.deepEqual(calls, [['object', 'a']]);
    } else {
      assert.equal(await lookup('a'), null);
      assert.equal(await lookup('b'), null);
      assert.deepEqual(calls, [
        ['object', 'a'],
        ['string', 'a'],
        ['string', 'b'],
      ]);
    }
  }
});

test('fresh published lookups share only a future query and isolate missing and broken rows', async () => {
  const batchStarted = createDeferred<void>();
  const releaseBatch = createDeferred<void>();
  const queries: Array<string | string[]> = [];
  let access = 'public';
  const failure = Error('Public lookup query failed');
  const pool = {
    async query(sql: string | { name: string }, [names]: [string | string[]]) {
      assert.equal(typeof sql, Array.isArray(names) ? 'string' : 'object');
      queries.push(names);
      if (Array.isArray(names) && names.includes('unavailable')) throw failure;
      const rows = (typeof names === 'string' ? [names] : names)
        .filter((name) => name !== 'missing')
        .map((name) => ({
          ...createExecutionLookupRow(),
          lookup_name: name,
          endpoint_access: access,
          history_version_id: name === 'broken' ? null : 'published-version',
        }));
      if (Array.isArray(names)) {
        batchStarted.resolve();
        await releaseBatch.promise;
      }
      return { rows };
    },
  } as unknown as Pool;
  const db = createManagedWorkflowQueries(pool);
  const lookup = (name: string) => db.resolveExecutionPointerFromDatabase(pool, 'published', name, true);
  const initial = lookup('a');
  const previous = Promise.all([
    lookup('a'), lookup('a'), lookup('missing'), assert.rejects(lookup('broken'), { status: 503 }),
  ]);
  try {
    await withAsyncDeadline(batchStarted.promise, 'batched pointer query');
    access = 'internal';
    assert.equal((await withAsyncDeadline(lookup('a'), 'independent fresh lookup'))?.pointer.endpointAccess, 'internal');
    assert.deepEqual(queries, ['a', ['a', 'missing', 'broken'], 'a']);
  } finally {
    releaseBatch.resolve();
  }
  assert.equal((await initial)?.pointer.endpointAccess, 'public');
  const [first, second, missing] = await previous;
  assert.equal(first?.pointer.endpointAccess, 'public');
  assert.equal(second?.pointer.endpointAccess, 'public');
  assert.equal(missing, null);

  const offset = queries.length;
  const direct = lookup('a');
  const failed = await Promise.allSettled([lookup('unavailable'), lookup('b')]);
  assert.deepEqual(failed, Array(2).fill({ status: 'rejected', reason: failure }));
  assert.ok(await direct);
  assert.ok(await lookup('b'));
  assert.deepEqual(queries.slice(offset), ['a', ['unavailable', 'b'], 'b']);
});

test('managed latest execution lookup uses draft endpoint rows but still requires published lineage', async () => {
  const { pool, queries } = createExecutionLookupPool();
  const managedQueries = createManagedWorkflowQueries(pool);

  const result = await managedQueries.resolveExecutionPointerFromDatabase(pool, 'latest', 'latest-only');

  assert.ok(result);
  assert.equal(result.pointer.relativePath, 'Main.rivet-project');
  assert.equal(result.pointer.revisionId, 'resolved-revision');
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0]?.params, ['latest-only']);

  const normalizedSql = queries[0]!.text.replace(/\s+/g, ' ').trim();
  assert.match(normalizedSql, /JOIN workflow_revisions r ON r\.revision_id = w\.current_draft_revision_id/);
  assert.match(normalizedSql, /WHERE e\.lookup_name = \$1 AND e\.is_draft = TRUE AND w\.published_revision_id IS NOT NULL$/);
});

test('managed web app execution lookup uses the published web app slug and pinned revision', async () => {
  const { pool, queries } = createExecutionLookupPool();
  const managedQueries = createManagedWorkflowQueries(pool);

  const result = await managedQueries.resolveExecutionPointerFromDatabase(pool, 'web-app', 'app-slug');

  assert.ok(result);
  assert.equal(result.pointer.relativePath, 'Main.rivet-project');
  assert.equal(result.pointer.revisionId, 'resolved-revision');
  assert.equal(result.pointer.webAppUiGraphId, 'ui-graph-a');
  assert.deepEqual(result.pointer.webAppAllowedEmails, ['user@example.com']);
  assert.equal(result.pointer.webAppId, 'web-app-a');
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0]?.params, ['app-slug']);

  const normalizedSql = queries[0]!.text.replace(/\s+/g, ' ').trim();
  assert.match(normalizedSql, /FROM workflow_web_apps app/);
  assert.match(normalizedSql, /app\.app_id AS web_app_id/);
  assert.match(normalizedSql, /JOIN workflow_revisions r ON r\.revision_id = app\.revision_id/);
  assert.match(normalizedSql, /app\.allowed_emails/);
  assert.match(normalizedSql, /WHERE app\.slug_lookup_name = \$1$/);
});

test('managed web app access-policy lookup reads the current binding without a revision blob', async () => {
  const { pool, queries } = createExecutionLookupPool();
  const managedQueries = createManagedWorkflowQueries(pool);

  const result = await managedQueries.resolveWebAppAccessPolicyFromDatabase(pool, 'app-slug');

  assert.deepEqual(result, {
    appId: 'web-app-a',
    relativePath: 'Main.rivet-project',
    uiGraphId: 'ui-graph-a',
    allowedEmails: ['user@example.com'],
  });
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0]?.params, ['app-slug']);

  const normalizedSql = queries[0]!.text.replace(/\s+/g, ' ').trim();
  assert.match(normalizedSql, /FROM workflow_web_apps app JOIN workflows w ON w\.workflow_id = app\.workflow_id/);
  assert.match(normalizedSql, /SELECT app\.app_id, w\.relative_path/);
  assert.equal(normalizedSql.includes('workflow_revisions'), false);
  assert.match(normalizedSql, /WHERE app\.slug_lookup_name = \$1$/);
});

test('managed latest web app execution lookup uses the published web app slug and current draft revision', async () => {
  const { pool, queries } = createExecutionLookupPool();
  const managedQueries = createManagedWorkflowQueries(pool);

  const result = await managedQueries.resolveExecutionPointerFromDatabase(pool, 'latest-web-app', 'app-slug');

  assert.ok(result);
  assert.equal(result.pointer.relativePath, 'Main.rivet-project');
  assert.equal(result.pointer.revisionId, 'resolved-revision');
  assert.equal(result.pointer.webAppUiGraphId, 'ui-graph-a');
  assert.deepEqual(result.pointer.webAppAllowedEmails, ['user@example.com']);
  assert.equal(result.pointer.webAppId, 'web-app-a');
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0]?.params, ['app-slug']);

  const normalizedSql = queries[0]!.text.replace(/\s+/g, ' ').trim();
  assert.match(normalizedSql, /FROM workflow_web_apps app/);
  assert.match(normalizedSql, /JOIN workflow_revisions r ON r\.revision_id = w\.current_draft_revision_id/);
  assert.match(normalizedSql, /app\.allowed_emails/);
  assert.match(normalizedSql, /WHERE app\.slug_lookup_name = \$1$/);
});

test('offline verification reads the installed schema and bucket while copy requires migration permissions', async (t) => {
  const names = ['KUBERNETES_SERVICE_HOST', 'RIVET_SCHEMA_MIGRATION_RELEASE', 'RIVET_MANAGED_WORKFLOW_SCHEMA_MODE'];
  const previous = names.map((name) => process.env[name]);
  process.env.KUBERNETES_SERVICE_HOST = '127.0.0.1';
  delete process.env.RIVET_SCHEMA_MIGRATION_RELEASE;
  process.env.RIVET_MANAGED_WORKFLOW_SCHEMA_MODE = 'migrate';
  t.after(() =>
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    }),
  );
  for (const migrationMode of ['verify', 'copy'] as const) {
    let bucketChecks = 0;
    let bucketCreates = 0;
    let schemaChecks = 0;
    const blob = {
      checkHealth: async () => {
        bucketChecks++;
      },
      initialize: async () => {
        bucketCreates++;
      },
    } as ManagedWorkflowBlobStore;
    const context = createManagedWorkflowContext(
      {
        databaseMode: 'managed',
        databaseUrl: `postgresql://fixture@127.0.0.1:1/migration_${migrationMode}`,
        databaseSslMode: 'disable',
        objectStorageBucket: 'fixture',
        objectStorageRegion: 'us-east-1',
        objectStorageEndpoint: 'http://127.0.0.1:1',
        objectStoragePrefix: 'workflows/',
        objectStorageAccessKeyId: 'fixture',
        objectStorageSecretAccessKey: 'fixture',
        objectStorageForcePathStyle: true,
      },
      blob,
      { migrationMode },
    );
    t.mock.method(context.pool, 'connect', async () => {
      schemaChecks++;
      throw new Error('schema verification reached');
    });
    try {
      await assert.rejects(
        context.initialize(),
        migrationMode === 'verify'
          ? /schema verification reached/
          : /Kubernetes schema migration requires its release identity/,
      );
      assert.equal(bucketChecks, migrationMode === 'verify' ? 1 : 0);
      assert.equal(bucketCreates, migrationMode === 'verify' ? 0 : 1);
      assert.equal(schemaChecks, migrationMode === 'verify' ? 1 : 0);
    } finally {
      await context.dispose();
    }
  }
});
