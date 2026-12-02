import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

export const SCHEMA_PROBE_TIMING = Object.freeze({
  settlementMs: 20_000,
  roundMs: 20_000,
  // Covers image startup, two rounds, final peer acknowledgement and SQL reads.
  jobSeconds: 180,
});

export function schemaJobDeadline() {
  return Date.now() + SCHEMA_PROBE_TIMING.jobSeconds * 1000;
}

export function schemaJoinDeadline(jobDeadline) {
  // Preserve both repository rounds, the final acknowledgement and SQL settlement.
  return jobDeadline - 3 * SCHEMA_PROBE_TIMING.roundMs - SCHEMA_PROBE_TIMING.settlementMs;
}

export async function waitForSchemaPeer(check, deadline, step) {
  const assertTime = () =>
    assert.ok(Date.now() < deadline, `Mixed-schema peer did not complete its bounded ${step} barrier`);
  for (;;) {
    assertTime();
    const ready = await check();
    assertTime(); // A dispatched SQL read settles even if its response arrives late.
    if (ready) return;
    await delay(Math.min(25, Math.max(0, deadline - Date.now())));
  }
}

/** Only explicitly reviewed expands have behavioral probes.
 * A future schema change must extend this matrix, not inherit a generic green flag. */
export function assertProbedSchemaTransition(from, to) {
  assert.ok(
    (from === 17 && to === 18) ||
      (from === 18 && to === 19) ||
      (from === 19 && to === 20) ||
      (from === 20 && to === 21) ||
      (from === 21 && to === 22) ||
      (from === 23 && to === 24) ||
      ((from === 23 || from === 24) && to === 25),
    'Schema transition has no reviewed mixed-writer probe',
  );
}

export function assertSchemaCompatibilityEvidence(value, release, from) {
  const to = release.database.managedWorkflowSchema.version;
  if (from === to) return;
  assertProbedSchemaTransition(from, to);
  const expected = release.lineage?.predecessor?.images?.api;
  assert.ok(value?.protocol === 1 && value.from === from && value.to === to, 'Missing schema compatibility evidence');
  assert.deepEqual(value.predecessorApi, expected, 'Schema predecessor image changed');
  assert.deepEqual(value.candidateApi, release.images.api, 'Schema candidate image changed');
  assert.match(value.runId ?? '', /^[a-f0-9]{32}$/);
  assert.equal(value.lockContention, true, 'Missing bounded DDL contention proof');
  assert.equal(value.repositories?.length, 2, 'Missing mixed repository proof');
  for (const [role, version] of [
    ['previous', from],
    ['candidate', to],
  ]) {
    const rows = value.repositories.filter((r) => r.role === role);
    assert.equal(rows.length, 1, 'Duplicate or missing schema participant');
    assert.deepEqual(rows[0], { role, version, runId: value.runId, rounds: 2, peerRowsRead: 2 });
  }
  return structuredClone(value);
}

/** Both local and Kubernetes runners apply the same per-worker receipt contract. */
export function readSchemaRepositoryReceipt(output, { role, version, runId }) {
  const rows = output.split('\n').filter((line) => line.startsWith('RIVET_SCHEMA_PROBE_RESULT '));
  assert.equal(rows.length, 1, 'Missing or duplicate schema repository receipt');
  const value = JSON.parse(rows[0].slice('RIVET_SCHEMA_PROBE_RESULT '.length));
  assert.deepEqual(
    value,
    { role, version, runId, rounds: 2, peerRowsRead: 2, ...(role === 'candidate' ? { lockContention: true } : {}) },
    'Schema receipt does not match its observed worker',
  );
  return value;
}

/** Real PostgreSQL lock-queue check in a newly created private fixture schema.
 * The actual migration SQL and actual rolling budgets come from the candidate. */
export async function probeSchemaLockContention(pool, schema, migration) {
  assert.match(schema, /^rivet_schema_probe_[a-f0-9]{32}$/);
  if (migration.version === 21) return probeResourceSchemaLockContention(pool, schema, migration);
  if (migration.version === 24 || migration.version === 25)
    return probeEventSchemaLockContention(pool, schema, migration);
  assert.ok([18, 19, 20, 22].includes(migration.version));
  const endpointRelease = migration.version === 22;
  const table = endpointRelease
    ? 'workflow_published_versions'
    : migration.version === 19
      ? 'workflow_revisions'
      : 'workflow_recordings';
  const id = endpointRelease ? 'version_id' : migration.version === 19 ? 'revision_id' : 'recording_id';
  const columns = endpointRelease
    ? ['release_id', 'restored_from']
    : migration.version === 18
      ? ['cost_json']
      : migration.version === 19
        ? ['reference_summary']
        : [];
  const clients = [];
  try {
    for (let i = 0; i < 3; i++) clients.push(await pool.connect());
    const [blocker, ddl, reader] = clients;
    if (endpointRelease) await blocker.query(`CREATE TABLE ${schema}.workflows(workflow_id TEXT PRIMARY KEY)`);
    await blocker.query(`CREATE TABLE ${schema}.${table}(${id} TEXT PRIMARY KEY)`);
    await blocker.query(`INSERT INTO ${schema}.${table} VALUES ('preserved')`);
    await blocker.query(`INSERT INTO ${schema}.${table} SELECT 'retained-'||n FROM generate_series(1,10000) n`);
    const fileNode = (await blocker.query('SELECT pg_relation_filenode($1::regclass) AS id', [`${schema}.${table}`]))
      .rows[0].id;
    await blocker.query('BEGIN');
    await blocker.query(`SELECT * FROM ${schema}.${table}`);
    // Installing the deletion trigger takes SHARE ROW EXCLUSIVE. It waits for
    // a writer, while ordinary readers remain compatible with that lock.
    if (migration.version === 20)
      await blocker.query(`UPDATE ${schema}.${table} SET ${id}=${id} WHERE ${id}='preserved'`);
    await ddl.query('BEGIN');
    await ddl.query(
      `SET LOCAL search_path TO ${schema}; SET LOCAL lock_timeout='1000ms'; SET LOCAL statement_timeout='5000ms'`,
    );
    const blocked = ddl.query(migration.sql);
    // Attach rejection immediately; observing pg_locks must not create an
    // unhandled rejection if PostgreSQL returns the lock timeout first.
    const settled = blocked.then(
      () => null,
      (error) => error,
    );
    const deadline = Date.now() + 3000;
    for (;;) {
      const waiting = await reader.query('SELECT 1 FROM pg_locks WHERE pid=$1 AND NOT granted', [ddl.processID]);
      if (waiting.rowCount) break;
      assert.ok(Date.now() < deadline, 'DDL never entered the expected lock queue');
      await delay(10);
    }
    await reader.query("BEGIN; SET LOCAL statement_timeout='2500ms'");
    const started = Date.now();
    // The reader may lose its connection before the DDL timeout is observed.
    // Attach both handlers now; still settle the DDL before releasing leases.
    const ordinaryRead = reader.query(`SELECT * FROM ${schema}.${table} WHERE ${id}='preserved'`).then(
      (result) => ({ result, elapsedMs: Date.now() - started }),
      (error) => ({ error }),
    );
    assert.equal((await settled)?.code, '55P03', 'Contended rolling DDL must time out, not commit');
    await ddl.query('ROLLBACK');
    const observedRead = await ordinaryRead;
    if ('error' in observedRead) throw observedRead.error;
    assert.deepEqual(observedRead.result.rows, [{ [id]: 'preserved' }]);
    await reader.query('COMMIT');
    assert.ok(
      observedRead.elapsedMs < 2500,
      `Queued application read exceeded its 2500ms bound (${observedRead.elapsedMs}ms)`,
    );
    await blocker.query('COMMIT');
    await ddl.query('BEGIN');
    await ddl.query(
      `SET LOCAL search_path TO ${schema}; SET LOCAL lock_timeout='1000ms'; SET LOCAL statement_timeout='5000ms'`,
    );
    await ddl.query(migration.sql);
    await ddl.query('COMMIT');
    assert.deepEqual((await reader.query(`SELECT * FROM ${schema}.${table} WHERE ${id}='preserved'`)).rows, [
      { [id]: 'preserved', ...Object.fromEntries(columns.map((column) => [column, null])) },
    ]);
    assert.equal((await reader.query(`SELECT count(*)::int AS n FROM ${schema}.${table}`)).rows[0].n, 10001);
    assert.equal(
      (await reader.query('SELECT pg_relation_filenode($1::regclass) AS id', [`${schema}.${table}`])).rows[0].id,
      fileNode,
      'Reviewed expand must not rewrite retained rows',
    );
  } finally {
    const outcomes = await Promise.allSettled(clients.map((client) => client.query('ROLLBACK')));
    clients.forEach((client, index) =>
      client.release(outcomes[index].status === 'rejected' ? outcomes[index].reason : undefined),
    );
  }
}

async function probeEventSchemaLockContention(pool, schema, migration) {
  const table = migration.version === 25 ? 'workflow_event_run_results' : 'workflow_events';
  assert.ok(migration.sql.includes(`CREATE TABLE ${table}`));
  const clients = [];
  try {
    for (let i = 0; i < 3; i++) clients.push(await pool.connect());
    const [blocker, ddl, reader] = clients;
    await reader.query(`CREATE TABLE ${schema}.legacy_execution_probe(id TEXT PRIMARY KEY)`);
    await reader.query(`INSERT INTO ${schema}.legacy_execution_probe VALUES ('preserved')`);
    const before = (
      await reader.query('SELECT pg_relation_filenode($1::regclass) AS id', [`${schema}.legacy_execution_probe`])
    ).rows[0].id;
    // An uncommitted name collision can block even a new-table migration.
    // It must time out without obstructing existing workflow tables.
    await blocker.query(`BEGIN; CREATE TABLE ${schema}.${table}(blocker INTEGER)`);
    await ddl.query(
      `BEGIN; SET LOCAL search_path TO ${schema}; SET LOCAL lock_timeout='1000ms'; SET LOCAL statement_timeout='5000ms'`,
    );
    const attempted = ddl.query(migration.sql).then(
      () => null,
      (error) => error,
    );
    const deadline = Date.now() + 3000;
    while (!(await reader.query('SELECT 1 FROM pg_locks WHERE pid=$1 AND NOT granted', [ddl.processID])).rowCount) {
      assert.ok(Date.now() < deadline, 'Event DDL did not enter the expected lock queue');
      await delay(10);
    }
    await reader.query("BEGIN; SET LOCAL statement_timeout='1500ms'");
    await reader.query(`INSERT INTO ${schema}.legacy_execution_probe VALUES ('ordinary-work')`);
    assert.equal((await reader.query(`SELECT count(*)::int AS n FROM ${schema}.legacy_execution_probe`)).rows[0].n, 2);
    await reader.query('COMMIT');
    assert.equal((await attempted)?.code, '55P03', 'Contended event DDL must fail within the rolling lock budget');
    await ddl.query('ROLLBACK');
    await blocker.query('ROLLBACK');
    assert.equal((await reader.query('SELECT to_regclass($1) AS name', [`${schema}.${table}`])).rows[0].name, null);
    await ddl.query(
      `BEGIN; SET LOCAL search_path TO ${schema}; SET LOCAL lock_timeout='1000ms'; SET LOCAL statement_timeout='5000ms'`,
    );
    await ddl.query(migration.sql);
    await ddl.query('COMMIT');
    assert.equal((await reader.query(`SELECT count(*)::int AS n FROM ${schema}.${table}`)).rows[0].n, 0);
    assert.equal(
      (await reader.query('SELECT pg_relation_filenode($1::regclass) AS id', [`${schema}.legacy_execution_probe`]))
        .rows[0].id,
      before,
    );
  } finally {
    const outcomes = await Promise.allSettled(clients.map((client) => client.query('ROLLBACK')));
    clients.forEach((client, index) =>
      client.release(outcomes[index].status === 'rejected' ? outcomes[index].reason : undefined),
    );
  }
}

async function probeResourceSchemaLockContention(pool, schema, migration) {
  const clients = [];
  try {
    for (let i = 0; i < 3; i++) clients.push(await pool.connect());
    const [blocker, ddl, reader] = clients;
    for (const client of clients) await client.query(`SET search_path TO ${schema}`);
    // An interrupted/replayed installation may already have a telemetry table.
    // Its index lock must stay bounded without obstructing ordinary run writes.
    const firstTable = migration.sql.slice(0, migration.sql.indexOf('CREATE INDEX'));
    assert.ok(firstTable.includes('resource_monitoring_instances'));
    await blocker.query(firstTable);
    await blocker.query(
      `INSERT INTO resource_monitoring_instances VALUES ('probe','retained','execution','fixture','node-process','{}',1,1,'{}',0)`,
    );
    await reader.query('CREATE TABLE legacy_execution_probe(id TEXT PRIMARY KEY)');
    await blocker.query("BEGIN; UPDATE resource_monitoring_instances SET last_at=2 WHERE incarnation='retained'");
    await ddl.query("BEGIN; SET LOCAL lock_timeout='1000ms'; SET LOCAL statement_timeout='5000ms'");
    const attempted = ddl.query(migration.sql).then(
      () => null,
      (error) => error,
    );
    const deadline = Date.now() + 3000;
    while (!(await reader.query('SELECT 1 FROM pg_locks WHERE pid=$1 AND NOT granted', [ddl.processID])).rowCount) {
      assert.ok(Date.now() < deadline, 'Telemetry DDL did not enter the expected lock queue');
      await delay(10);
    }
    await reader.query("SET statement_timeout='1500ms'");
    await reader.query("INSERT INTO legacy_execution_probe VALUES ('ordinary-work')");
    assert.equal((await attempted)?.code, '55P03');
    await ddl.query('ROLLBACK');
    await blocker.query('COMMIT');
    await ddl.query("BEGIN; SET LOCAL lock_timeout='1000ms'; SET LOCAL statement_timeout='5000ms'");
    await ddl.query(migration.sql);
    await ddl.query('COMMIT');
    assert.equal((await reader.query('SELECT count(*)::int AS n FROM resource_monitoring_instances')).rows[0].n, 1);
    assert.equal((await reader.query('SELECT count(*)::int AS n FROM legacy_execution_probe')).rows[0].n, 1);
  } finally {
    await Promise.allSettled(clients.map((client) => client.query('ROLLBACK')));
    for (const client of clients) {
      await client.query('RESET search_path; RESET statement_timeout').catch(() => {});
      client.release();
    }
  }
}

/** Exercise image-owned insertion and listing code; no reimplemented SQL writer.
 * Both participants read the other's committed rows before either advances. */
export async function probeSchemaRepositories({
  pool,
  modules,
  role,
  runId,
  version,
  targetVersion = 18,
  timeoutMs = SCHEMA_PROBE_TIMING.roundMs,
  jobDeadline,
  joinDeadline = schemaJoinDeadline(jobDeadline),
}) {
  assert.ok(['previous', 'candidate'].includes(role));
  assert.match(runId, /^[a-f0-9]{32}$/);
  assert.ok(Number.isSafeInteger(jobDeadline) && Number.isSafeInteger(joinDeadline) && joinDeadline <= jobDeadline);
  assert.ok(Number.isFinite(timeoutMs) && timeoutMs > 0);
  assert.ok(Date.now() < joinDeadline, 'Mixed-schema peer did not complete its bounded startup barrier');
  const schema = `rivet_schema_probe_${runId}`,
    workflowId = `schema-probe-${runId}`;
  const peer = role === 'previous' ? 'candidate' : 'previous';
  const wait = (check, step = 'round') =>
    waitForSchemaPeer(check, step === 'startup' ? joinDeadline : Math.min(jobDeadline, Date.now() + timeoutMs), step);
  let lockContention = false;
  if (role === 'candidate') {
    await pool.query(`CREATE SCHEMA ${schema}`); // No IF NOT EXISTS: never adopt another attempt.
    await pool.query(`CREATE TABLE ${schema}.participants(role TEXT PRIMARY KEY, round INTEGER NOT NULL)`);
    await probeSchemaLockContention(
      pool,
      schema,
      modules.migrations.MANAGED_WORKFLOW_SCHEMA_MIGRATIONS.find((m) => m.version === targetVersion),
    );
    lockContention = true;
    if (targetVersion === 19)
      await pool.query(
        `INSERT INTO workflows(workflow_id,name,file_name,relative_path,folder_relative_path,current_draft_revision_id)
        VALUES($1,'Schema compatibility fixture',$1||'.rivet-project',$1||'.rivet-project','','fixture')`,
        [workflowId],
      );
  } else
    await wait(
      async () => (await pool.query('SELECT to_regclass($1) AS name', [`${schema}.participants`])).rows[0].name,
      'startup',
    );
  const factory = modules.factory.createManagedWorkflowRevisionFactory({
    blobStore: {},
    queueObjectDeletions: async () => {
      throw Error('Schema probe must not delete artifacts');
    },
  });
  const service = modules.recordings.createManagedWorkflowRecordingService({
    context: {
      pool,
      initialize: async () => {},
      db: modules.db,
      mappers: modules.mappers,
      revisions: factory,
      maintenance: {},
      blobStore: {},
    },
  });
  const cost = { status: 'complete', knownCostUsd: 0.125 };
  const queries = modules.db.createManagedWorkflowQueries(pool);
  const events =
    role === 'candidate' && targetVersion >= 24 ? new modules.events.WorkflowEventStore(pool, pool, 30) : null;
  if (targetVersion === 19)
    await wait(
      async () => (await pool.query('SELECT 1 FROM workflows WHERE workflow_id=$1', [workflowId])).rowCount === 1,
      'startup',
    );
  // Image pulling/scheduling can stagger workers. Start the short round budget
  // only after both processes have joined; this does not retry a graph or write.
  await pool.query(`INSERT INTO ${schema}.participants VALUES($1,0)`, [role]);
  await wait(
    async () => (await pool.query(`SELECT 1 FROM ${schema}.participants WHERE role=$1`, [peer])).rowCount === 1,
    'startup',
  );
  const receipts = [];
  const verifyEvents = async () => {
    const times = receipts.map((receipt) => Date.parse(receipt.recordedAt));
    const result = await events.query({
      from: new Date(Math.min(...times)).toISOString(),
      to: new Date(Math.max(...times) + 1).toISOString(),
      mode: 'events',
      eventName: 'schema-compatibility',
      ...(targetVersion >= 25 ? { includeRunMetadata: true } : {}),
      filter: { field: { kind: 'metadata', name: 'rootProjectId' }, operator: 'eq', value: workflowId },
    });
    assert.deepEqual(
      result.rows.map((row) => row.eventId).sort(),
      receipts.map((row) => row.eventId).sort(),
      'Candidate must read every event returned by the fixture writes',
    );
    if (targetVersion >= 25)
      for (const row of result.rows) {
        assert.equal(row.metadata.runResult, 'successful');
        assert.equal(row.metadata.runDurationMs, 12.5);
      }
  };
  for (let round = 1; round <= 2; round++) {
    if (targetVersion === 19) {
      const revisionId = `${workflowId}-${role}-${round}`;
      await factory.insertRevision(pool, {
        revision_id: revisionId,
        workflow_id: workflowId,
        project_blob_key: `fixture/${revisionId}`,
        dataset_blob_key: null,
        stats_graph_count: 0,
        stats_total_node_count: 0,
        stats_web_app_count: 0,
        ...(version >= 19
          ? {
              reference_summary: {
                version: 1,
                state: 'complete',
                projectId: workflowId,
                graphCalls: [],
                projectTargets: [],
              },
            }
          : {}),
      });
    }
    await factory.insertRecordingRow(
      pool,
      {
        recordingId: `${workflowId}-${role}-${round}`,
        workflowId,
        sourceProjectName: 'Schema compatibility fixture',
        sourceProjectRelativePath: `${workflowId}.rivet-project`,
        runKind: 'published',
        status: 'succeeded',
        durationMs: 1,
        endpointNameAtExecution: workflowId,
        executionIdentity: { surface: 'workflow_endpoint' },
        cost: role === 'candidate' ? cost : undefined,
        errorMessage: null,
        recordingBlobKey: `fixture/${runId}/${role}/${round}`,
        replayProjectBlobKey: `fixture/${runId}/project`,
        replayDatasetBlobKey: null,
        hasReplayDataset: false,
        recordingCompressedBytes: 0,
        recordingUncompressedBytes: 0,
        projectCompressedBytes: 0,
        projectUncompressedBytes: 0,
        datasetCompressedBytes: 0,
        datasetUncompressedBytes: 0,
      },
      { timestampMode: 'now', onConflict: 'fail', cleanupContext: 'schema compatibility' },
    );
    if (events) {
      const metadata = {
        rootRunId: `${workflowId}-${round}`,
        graphRunId: `${workflowId}-${round}`,
        processId: `event-${round}`,
        splitIndex: 0,
        projectId: workflowId,
        rootProjectId: workflowId,
        graphId: 'main',
        nodeId: 'event',
        projectName: 'Schema fixture',
        graphName: 'Main',
        nodeName: 'Event',
      };
      const event = {
        operationId: JSON.stringify([metadata.rootRunId, metadata.graphRunId, metadata.processId, 0]),
        eventName: 'schema-compatibility',
        metadata,
        payload: JSON.stringify({ round }),
      };
      const first = await events.append(event, 'schema-probe');
      assert.equal(first.error, null, 'Candidate event write must succeed during mixed-version operation');
      assert.deepEqual(await events.append(event, 'schema-probe'), first, 'Event receipt retry must remain idempotent');
      receipts.push(first);
      if (targetVersion >= 25) {
        const completion = {
          rootRunId: metadata.rootRunId,
          rootProjectId: workflowId,
          result: 'successful',
          durationMs: 12.5,
          lastRecordedAt: first.recordedAt,
          unresolvedOperations: [],
          unresolvedOverflow: false,
        };
        await events.completeRun(completion, 'schema-probe');
        await events.completeRun(completion, 'schema-probe');
        await verifyEvents();
      }
    }
    await pool.query(
      `INSERT INTO ${schema}.participants VALUES($1,$2) ON CONFLICT(role) DO UPDATE SET round=excluded.round`,
      [role, round],
    );
    await wait(
      async () =>
        (await pool.query(`SELECT round FROM ${schema}.participants WHERE role=$1`, [peer])).rows[0]?.round >= round,
    );
    const page = await service.listWorkflowRecordingRunsPage(workflowId, 1, 100, 'all');
    if (targetVersion === 19) {
      const revision = await queries.getRevision(pool, `${workflowId}-${peer}-${round}`);
      assert.equal(revision?.workflow_id, workflowId, 'Image could not read peer revision');
    }
    assert.ok(
      page.runs.some((r) => r.id === `${workflowId}-${peer}-${round}`),
      'Image could not read peer recording',
    );
    if (role === 'candidate') {
      for (const row of page.runs) assert.deepEqual(row.cost, row.id.includes('-candidate-') ? cost : undefined);
    }
  }
  // The old image must finish its reads before the candidate removes exact fixture rows.
  await pool.query(`UPDATE ${schema}.participants SET round=3 WHERE role=$1`, [role]);
  if (role === 'candidate') {
    await wait(
      async () =>
        (await pool.query(`SELECT round FROM ${schema}.participants WHERE role=$1`, [peer])).rows[0]?.round === 3,
    );
    const stored = (
      await pool.query('SELECT recording_id,cost_json FROM workflow_recordings WHERE workflow_id=$1', [workflowId])
    ).rows;
    assert.equal(stored.length, 4);
    for (const row of stored)
      assert.deepEqual(
        row.cost_json === null ? null : JSON.parse(row.cost_json),
        row.recording_id.includes('-candidate-') ? cost : null,
      );
    if (targetVersion === 19) {
      const revisions = (
        await pool.query('SELECT revision_id,reference_summary FROM workflow_revisions WHERE workflow_id=$1', [
          workflowId,
        ])
      ).rows;
      assert.equal(revisions.length, 4);
      for (const row of revisions)
        assert.equal(row.reference_summary?.state ?? null, row.revision_id.includes('-candidate-') ? 'complete' : null);
      await pool.query('DELETE FROM workflows WHERE workflow_id=$1', [workflowId]);
    }
    if (events) {
      await verifyEvents();
      await pool.query('DELETE FROM workflow_events WHERE root_project_id=$1 AND operation_id=ANY($2::text[])', [
        workflowId,
        [1, 2].map((round) =>
          JSON.stringify([`${workflowId}-${round}`, `${workflowId}-${round}`, `event-${round}`, 0]),
        ),
      ]);
      if (targetVersion >= 25)
        await pool.query("DELETE FROM workflow_event_run_results WHERE source='schema-probe' AND root_project_id=$1", [
          workflowId,
        ]);
      events.closeAdmission();
    }
    await pool.query('DELETE FROM workflow_recordings WHERE workflow_id=$1 AND recording_id=ANY($2::text[])', [
      workflowId,
      ['previous', 'candidate'].flatMap((r) => [1, 2].map((n) => `${workflowId}-${r}-${n}`)),
    ]);
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
  }
  assert.ok(Date.now() < jobDeadline, 'Schema worker exceeded its execution deadline');
  return { role, version, runId, rounds: 2, peerRowsRead: 2, ...(role === 'candidate' ? { lockContention } : {}) };
}
