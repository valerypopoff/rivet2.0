import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { WorkflowEventStore } from '../../workflow-events/store.js';
import {
  migrateManagedWorkflowSchema,
  verifyManagedWorkflowSchema,
} from '../../routes/workflows/managed/schema-migrations.js';

/** Reconstructs the immediately preceding additive schema in this disposable fixture only. */
export async function verifyRunOutcomeMigration(db: Pool) {
  const oldLedger = (
    await db.query(
      'SELECT version,name,checksum FROM managed_workflow_schema_migrations WHERE version<25 ORDER BY version',
    )
  ).rows;
  await db.query('BEGIN');
  await db.query('DROP TABLE workflow_event_run_results');
  await db.query('DELETE FROM managed_workflow_schema_migrations WHERE version=25');
  await db.query('COMMIT');
  await db.query(`INSERT INTO workflow_events(event_id,event_name,operation_id,source,project_id,root_project_id,metadata,payload)
    VALUES(gen_random_uuid(),'upgrade-fixture','upgrade-fixture','upgrade-fixture','p','p','{}','{"preserved":true}')`);
  // Fail after the table and first index have been created, proving transaction rollback.
  await db.query('CREATE TABLE workflow_event_run_results_unresolved_idx(id integer)');
  await assert.rejects(migrateManagedWorkflowSchema(db), /already exists/);
  assert.equal((await db.query("SELECT to_regclass('workflow_event_run_results') AS relation")).rows[0].relation, null);
  assert.equal(
    (await db.query('SELECT count(*)::int AS n FROM managed_workflow_schema_migrations WHERE version=25')).rows[0].n,
    0,
  );
  await db.query('DROP TABLE workflow_event_run_results_unresolved_idx');
  const starts = await Promise.all([migrateManagedWorkflowSchema(db), migrateManagedWorkflowSchema(db)]);
  assert.deepEqual(
    starts.flatMap((result) => result.appliedVersions),
    [25],
  );
  await verifyManagedWorkflowSchema(db);
  assert.deepEqual(
    (
      await db.query(
        'SELECT version,name,checksum FROM managed_workflow_schema_migrations WHERE version<25 ORDER BY version',
      )
    ).rows,
    oldLedger,
  );
  assert.deepEqual(
    (await db.query("SELECT payload FROM workflow_events WHERE operation_id='upgrade-fixture'")).rows[0].payload,
    { preserved: true },
  );
  await db.query("DELETE FROM workflow_events WHERE operation_id='upgrade-fixture'");
}

/** Real-transaction characterization; removes only its own fixtures. */
export async function verifyWorkflowEventRunOutcomes(db: Pool, store: WorkflowEventStore) {
  const root = randomUUID(),
    project = randomUUID(),
    source = 'run-outcome-tests';
  const filter = {
    field: { kind: 'metadata' as const, name: 'rootProjectId' as const },
    operator: 'eq' as const,
    value: project,
  };
  const query = {
    from: new Date(Date.now() - 3600000).toISOString(),
    to: new Date(Date.now() + 10000).toISOString(),
    filter,
    mode: 'events' as const,
    includeRunMetadata: true,
    limit: 1,
  };
  const value = {
    rootRunId: root,
    rootProjectId: project,
    result: 'successful',
    durationMs: 1250,
    lastRecordedAt: null as string | null,
    unresolvedOperations: [],
    unresolvedOverflow: false,
  };
  const write = async (processId: string, run = root) => {
    const receipt = await store.append(
      {
        operationId: JSON.stringify([run, 'graph', processId, 0]),
        eventName: 'fixture',
        payload: '{"user_id":7}',
        metadata: {
          rootRunId: run,
          rootProjectId: project,
          projectId: 'child',
          graphRunId: 'graph',
          processId,
          splitIndex: 0,
          graphId: 'g',
          nodeId: 'n',
          projectName: 'Child',
          graphName: 'Main',
          nodeName: 'Event',
        },
      },
      source,
    );
    assert.equal(receipt.error, null);
    value.lastRecordedAt = receipt.recordedAt;
  };
  try {
    await write('first');
    await write('second');
    const immutable = (
      await db.query(
        'SELECT event_id,metadata,payload FROM workflow_events WHERE root_project_id=$1 ORDER BY event_id',
        [project],
      )
    ).rows;
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query('SAVEPOINT outcome_insert');
      await client.query(
        `INSERT INTO workflow_event_run_results(source,root_project_id,root_run_id,result,duration_ms,last_recorded_at)
        VALUES($1,$2,$3,'successful',1250,$4)`,
        [source, project, root, value.lastRecordedAt],
      );
      // Capture the view while the insert's top-level transaction is active,
      // including the savepoint case. Capturing it before BEGIN only tests a
      // future transaction, not the native snapshot's active-transaction set.
      const first = await store.query(query);
      assert.equal(first.rows[0]!.metadata.runResult, null);
      assert.equal(first.rows[0]!.metadata.runDurationMs, null);
      assert.ok(first.outcomeView && first.nextCursor);
      const uncommitted = await store.query({ ...query, cursor: first.nextCursor! });
      assert.equal(uncommitted.rows[0]!.metadata.runResult, null);
      await client.query('COMMIT');
      const old = await store.query({ ...query, cursor: first.nextCursor! });
      assert.equal(old.rows[0]!.metadata.runResult, null);
      const fresh = await store.query({ ...query, limit: 100 });
      assert.equal(fresh.rows.length, 2);
      assert.ok(
        fresh.rows.every((row) => row.metadata.runResult === 'successful' && row.metadata.runDurationMs === 1250),
      );
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    await store.completeRun(value, source);
    await assert.rejects(store.completeRun({ ...value, durationMs: 9000 }, source), /Conflicting/);
    assert.deepEqual(
      (
        await db.query(
          'SELECT event_id,metadata,payload FROM workflow_events WHERE root_project_id=$1 ORDER BY event_id',
          [project],
        )
      ).rows,
      immutable,
    );
    const summary = await store.query({
      ...query,
      mode: 'summary',
      metric: 'distinct',
      distinctField: { kind: 'data', path: ['user_id'] },
      groupBy: [{ kind: 'metadata', name: 'runResult' }],
      filter: {
        combinator: 'and',
        rules: [filter, { field: { kind: 'metadata', name: 'runDurationMs' }, operator: 'gte', value: 1000 }],
      },
    });
    assert.deepEqual(summary.groups, [{ keys: [{ type: 'string', value: 'successful' }], count: '1' }]);
    const batch = [];
    for (const result of ['failed', 'no-final-result'] as const) {
      const id = randomUUID();
      await write(result, id);
      batch.push({ source, completion: { ...value, rootRunId: id, result, durationMs: 0 } });
    }
    await store.completeRuns(batch);
    await store.completeRuns(batch); // Unknown acknowledgements can retry the same batch.
    const mixedRoot = randomUUID();
    await write('mixed-batch', mixedRoot);
    await assert.rejects(
      store.completeRuns([
        { source, completion: { ...value, durationMs: 999 } },
        { source, completion: { ...value, rootRunId: mixedRoot } },
      ]),
      /Conflicting/,
    );
    assert.equal(
      (await db.query('SELECT result FROM workflow_event_run_results WHERE root_run_id=$1', [mixedRoot])).rows[0]
        .result,
      'successful',
      'A conflicting retry must not lose unrelated valid summaries',
    );
    const all = await store.query({ ...query, limit: 100 });
    assert.ok(all.rows.some((row) => row.metadata.runResult === 'failed' && row.metadata.runDurationMs === 0));
    assert.ok(all.rows.some((row) => row.metadata.runResult === 'no-final-result'));
    // A logical restore can retain a source cluster's unrelated (even future) XIDs.
    // Facts from a previous database start are already committed at a new view.
    await db.query(
      "UPDATE workflow_event_run_results SET transaction_epoch='2000-01-01',created_xid='18446744073709551614'::xid8 WHERE root_project_id=$1",
      [project],
    );
    const restored = await store.query({ ...query, limit: 100 });
    assert.ok(restored.rows.every((row) => row.metadata.runResult !== null));
    const oldEpoch = JSON.parse(Buffer.from(restored.outcomeView!, 'base64url').toString());
    oldEpoch.epoch = '2000-01-01';
    await assert.rejects(
      store.query({ ...query, outcomeView: Buffer.from(JSON.stringify(oldEpoch)).toString('base64url') }),
      /view/,
    );
  } finally {
    await db.query('DELETE FROM workflow_events WHERE root_project_id=$1', [project]);
    await db.query('DELETE FROM workflow_event_run_results WHERE root_project_id=$1', [project]);
  }
}
