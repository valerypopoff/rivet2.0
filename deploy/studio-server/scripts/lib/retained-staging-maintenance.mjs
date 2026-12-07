import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { qualificationHash } from './runtime-qualification-execution.mjs';
import {
  assertStagingDataProvenance,
  provenanceBytesHash,
  isStagingObservationTable,
} from './staging-data-provenance.mjs';
import {
  drainRetainedReset,
  removeStagingExact,
  verifyStagingCleanup,
  verifyRetainedResetWriters,
  assertRetainedWriterSettlement,
} from './reusable-staging-cleanup.mjs';

export const RETAINED_RESET = 'retained-failed-upgrade-reset-v1';

// Only diagnostics produced by this comparison can reach the public report.
// Raw rows, object keys and assertion actual/expected values stay private.
const resetDataDifferences = new WeakMap();
export const resetDataDifference = (error) => resetDataDifferences.get(error);

function inventoryDelta(before, after, key) {
  const index = (rows) => {
    const result = new Map();
    for (const row of rows) {
      const id = key(row);
      const hashes = result.get(id) ?? [];
      hashes.push(provenanceBytesHash(row));
      result.set(id, hashes);
    }
    for (const hashes of result.values()) hashes.sort();
    return result;
  };
  const previous = index(before),
    current = index(after);
  return {
    before: before.length,
    after: after.length,
    added: [...current.keys()].filter((id) => !previous.has(id)).length,
    removed: [...previous.keys()].filter((id) => !current.has(id)).length,
    changed: [...current.keys()].filter(
      (id) => previous.has(id) && !isDeepStrictEqual(previous.get(id), current.get(id)),
    ).length,
    beforeHash: provenanceBytesHash(before),
    afterHash: provenanceBytesHash(after),
  };
}

function describeResetDifference(before, after) {
  const tables = [...new Set([...Object.keys(before.tables), ...Object.keys(after.tables)])]
    .sort()
    .filter((table) => !isDeepStrictEqual(before.tables[table], after.tables[table]));
  return {
    protocol: 1,
    reason: 'changed-since-settlement',
    tableCount: tables.length,
    tables: tables.slice(0, 8).map((table) => ({
      table: /^[a-z][a-z0-9_]{0,62}$/.test(table) ? table : null,
      // Without a stable identity, a content change is an added/removed hash.
      ...inventoryDelta(before.tables[table] ?? [], after.tables[table] ?? [], (row) => row.identity ?? row.hash),
    })),
    objects: inventoryDelta(before.objects, after.objects, (row) => row.key),
    truncated: tables.length > 8,
  };
}

// The operation's remaining budget also bounds cloud response bodies. A fresh
// per-request timeout must never extend the original maintenance deadline.
export function maintenanceFetch(remaining, fetchImpl = fetch) {
  return (url, options = {}) => {
    const ms = remaining();
    assert.ok(Number.isSafeInteger(ms) && ms > 0, 'Maintenance observation deadline expired');
    return fetchImpl(url, {
      ...options,
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(ms)].filter(Boolean)),
    });
  };
}

const actions = [
  'withdraw-staging-routes',
  'drain-staging-writers',
  'delete-staging-namespace',
  'verify-physical-absence',
  'delete-retained-record',
  'release-original-lock',
];

export function retainedResetScope(inspection, settings) {
  assert.equal(inspection.outcome, 'quarantine-observed');
  assert.equal(inspection.qualificationPassed, false);
  assert.equal(inspection.resetAuthorized, false);
  assert.equal(inspection.observedZeroActiveRuns, true);
  assert.equal(inspection.namespace, settings.retainedApplication.namespace);
  for (const key of ['registryUid', 'applicationUid', 'namespaceUid', 'lockGeneration', 'originalTerminalHash'])
    assert.ok(typeof inspection[key] === 'string' && inspection[key]);
  return {
    kind: RETAINED_RESET,
    operationId: inspection.operationId,
    inputHash: inspection.inputHash,
    registryUid: inspection.registryUid,
    applicationUid: inspection.applicationUid,
    namespace: inspection.namespace,
    namespaceUid: inspection.namespaceUid,
    lockGeneration: inspection.lockGeneration,
    originalTerminalHash: inspection.originalTerminalHash,
    clusterUid: settings.clusterUid,
    projectNumber: settings.projectNumber,
    expiryPolicy: 'expired-namespace-receipts-only',
    actions,
  };
}

export function verifyResetData(record, baseline, settled, current, now = Date.now()) {
  assert.equal(
    provenanceBytesHash(baseline),
    record.dataProvenance?.baseline?.sha256,
    'The original private baseline is missing or differs',
  );
  assert.equal(
    provenanceBytesHash(settled),
    record.dataProvenance?.settled?.sha256,
    'The original settled-data receipt is missing or differs',
  );
  assertStagingDataProvenance(settled, record, baseline);
  assertStagingDataProvenance(current, record, baseline);
  // Ignore only the explicitly identified system observations. No newly
  // accepted run or unknown data can be hidden by a change in aggregate counts.
  const fixed = (s) => ({
    tables: Object.fromEntries(
      Object.entries(s.tables)
        .filter(([table]) => !isStagingObservationTable(table))
        .map(([table, rows]) => [
          table,
          table === 'workflow_namespace_receipts' ? rows.filter((row) => !(Date.parse(row.expires_at) <= now)) : rows,
        ]),
    ),
    objects: s.objects,
  });
  const before = fixed(settled),
    after = fixed(current);
  if (!isDeepStrictEqual(after, before)) {
    const error = new assert.AssertionError({ message: 'Staging data changed since settlement; inspect before reset' });
    try {
      resetDataDifferences.set(error, describeResetDifference(before, after));
    } catch {
      // Optional diagnostics must never replace the original safety failure.
    }
    throw error;
  }
}

export async function inspectRetainedReset({
  inspection,
  settings,
  original,
  baseline,
  settled,
  readData,
  readResources,
  assertOriginal,
}) {
  await assertOriginal();
  const { record } = await original.read();
  const writerSettlement = structuredClone(
    assertRetainedWriterSettlement(
      record.dataProvenance?.writerSettlement,
      record.namespaceUid,
      provenanceBytesHash(settled),
    ),
  );
  await verifyRetainedResetWriters(original, writerSettlement);
  const current = await readData();
  verifyResetData(record, baseline, settled, current);
  const resources = await readResources();
  assert.ok(resources.length > 0 && resources.length <= 512);
  assert.ok(resources.every((r) => r.namespaceUid === inspection.namespaceUid));
  assert.equal(resources.filter((r) => r.kind === 'namespace' && r.uid === inspection.namespaceUid).length, 1);
  await assertOriginal();
  await verifyRetainedResetWriters(original, writerSettlement);
  return {
    protocol: 1,
    scope: { ...retainedResetScope(inspection, settings), release: record.release },
    resources,
    provenance: {
      baseline: provenanceBytesHash(baseline),
      settled: provenanceBytesHash(settled),
      writerSettlement: provenanceBytesHash(writerSettlement),
    },
    writerSettlement,
    observedAt: new Date().toISOString(),
    qualificationPassed: false,
    resetAuthorized: false,
  };
}

export function assertResetApproval(approval, plan, now = Date.now()) {
  assert.equal(approval.kind, RETAINED_RESET);
  assert.deepEqual(approval.scope, plan.scope, 'Approval scope differs from the inspected installation');
  assert.deepEqual(approval.provenance, plan.provenance, 'Approval data or writer proof differs');
  const start = Date.parse(approval.startsAt),
    end = Date.parse(approval.expiresAt);
  assert.ok(
    Number.isFinite(start) && Number.isFinite(end) && start <= now && now < end && end - start <= 90 * 60000,
    'Maintenance approval is not in its bounded 90-minute window',
  );
  assert.equal(approval.approved, true, 'Separate staging-deletion approval is required');
}

// Maintains a distinct journal. It never rewrites the failed qualification,
// invokes a new workflow run, or automatically starts another release.
export async function executeRetainedReset({
  plan,
  approval,
  journal,
  original,
  cloud,
  assertOriginal,
  readData,
  readResources,
  baseline,
  settled,
  wait,
  now = Date.now,
}) {
  const guard = async () => {
    assertResetApproval(approval, plan, now());
    await assertOriginal();
    const { record } = await original.read();
    assertRetainedWriterSettlement(plan.writerSettlement, plan.scope.namespaceUid, provenanceBytesHash(settled));
    assert.deepEqual(record.dataProvenance?.writerSettlement, plan.writerSettlement, 'Frozen writer evidence changed');
    assert.equal(plan.provenance.writerSettlement, provenanceBytesHash(plan.writerSettlement));
  };
  await guard();
  let { record } = await journal.read();
  assert.deepEqual(record.scope, plan.scope);
  assert.equal(record.maintenanceKind, RETAINED_RESET);
  assert.deepEqual(record.writerSettlement, plan.writerSettlement, 'Journal writer binding differs from its plan');
  const change = async (fn) => {
    await guard();
    return journal.change(fn);
  };
  const state = {
    ...journal,
    operation: original.operation,
    settings: original.settings,
    read: () => journal.read(),
    change,
    namespace: () => original.api.json('GET', `/api/v1/namespaces/${plan.scope.namespace}`),
    api: {
      ...original.api,
      json: async (method, resource, ...args) => {
        if (method !== 'GET') await guard();
        if (method === 'DELETE' && resource === `/api/v1/namespaces/${plan.scope.namespace}`)
          await verifyRetainedResetWriters(state, plan.writerSettlement);
        return original.api.json(method, resource, ...args);
      },
      exec: async (...args) => {
        await guard();
        return original.api.exec(...args);
      },
    },
  };
  if (!record.namespaceDeleteIssued) {
    await verifyRetainedResetWriters(state, plan.writerSettlement);
    const fresh = await readResources();
    const stable = (resources) =>
      resources
        .filter((r) => !['pod', 'configmap', 'secret', 'job'].includes(r.kind))
        .map((r) => [r.id, r.namespaceUid])
        .sort();
    assert.deepEqual(stable(fresh), stable(plan.resources), 'Staging resource ownership changed');
    verifyResetData((await original.read()).record, baseline, settled, await readData());
    await change((r) => {
      r.phase = 'settling';
      r.approval = approval;
      r.closed = true;
      r.inventory = plan.resources;
    });
    const inventory = async (_state, _cloud, { settlement } = {}) => {
      if (settlement) {
        assert.ok(settlement.length && settlement.every((s) => s.state === 'drained'));
        await change((r) => {
          r.phase = 'settled';
          r.settlement = settlement;
        });
        return plan.resources; // Preserve withdrawn native child IDs until their absence is proved.
      }
      const resources = await readResources();
      // Controller GC may remove an already withdrawn route/backend. Retain
      // its original identity for the final independent absence check.
      const known = new Map(plan.resources.map((r) => [r.id, r]));
      for (const item of resources) {
        assert.ok(known.has(item.id), 'New resource appeared during maintenance');
        assert.deepEqual(item, known.get(item.id));
      }
      return plan.resources;
    };
    await drainRetainedReset(state, cloud, wait, inventory);
    const writers = await verifyRetainedResetWriters(state, plan.writerSettlement);
    verifyResetData((await original.read()).record, baseline, settled, await readData());
    assert.deepEqual(
      await verifyRetainedResetWriters(state, plan.writerSettlement),
      writers,
      'Storage writers changed during data inspection',
    );
    for (const item of plan.resources.filter((r) => r.apiPath && r.kind !== 'pod')) {
      const live = await original.api.json('GET', item.apiPath);
      if (live) assert.equal(live.metadata.uid, item.uid, 'A reset target was replaced after writer fencing');
    }
    const namespace = await state.namespace();
    assert.equal(namespace?.metadata.uid, plan.scope.namespaceUid);
    assert.ok(!namespace.metadata.deletionTimestamp);
    // removeStagingExact also journals the target before its guarded DELETE.
    await change((r) => {
      assert.ok(!r.namespaceDeleteIssued);
      r.namespaceDeleteIssued = true;
      r.phase = 'deleting';
    });
    await removeStagingExact(
      state,
      plan.resources.find((r) => r.kind === 'namespace'),
    );
  }
  await wait('original staging namespace and physical resources absent', () => verifyStagingCleanup(state, cloud));
  const appPath = `/api/v1/namespaces/${original.settings.controlNamespace}/configmaps/${original.settings.retainedApplication.recordName}`;
  await removeStagingExact(state, { apiPath: appPath, uid: plan.scope.applicationUid });
  assert.equal(await original.api.json('GET', appPath), null, 'Retained application deletion is not confirmed');
  record = (await journal.read()).record;
  if (!record.lockReleaseIssued) {
    await change((r) => {
      assert.ok(!r.lockReleaseIssued);
      r.lockReleaseIssued = true;
    });
    await cloud.release(plan.scope.lockGeneration);
  }
  await cloud.assertReleased(); // A lost reply is observed, never dispatched again.
  await journal.change((r) => {
    r.phase = 'complete';
    r.completedAt = new Date(now()).toISOString();
  });
  return {
    protocol: 1,
    kind: RETAINED_RESET,
    scope: plan.scope,
    outcome: 'cleaned',
    qualificationPassed: false,
    inventoryHash: qualificationHash(plan.resources),
    completedAt: new Date(now()).toISOString(),
  };
}
