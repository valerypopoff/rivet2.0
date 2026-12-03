import assert from 'node:assert/strict';
import { autoscalerPolicy, executionPoolLimit } from './execution-autoscaler.mjs';

// The shared installation uses 100 GiB balanced boot disks, a 64 GiB recovery
// claim and two 2 GiB stores. Read boot disk sizes from GKE for each operation.
const dataClaimsGiB = 64 + 2 + 2;
const replacementHosts = 3;
const reviewLifetimeMs = 30 * 60_000;

function poolShapes(cluster) {
  const shapes = new Map();
  assert.ok(cluster.nodePools?.length, 'GKE node-pool inventory is empty');
  for (const { config } of cluster.nodePools) {
    const shape = config?.machineType;
    const match = /^(e2|ek|n1|n2|n2d)-(?:standard|highmem|highcpu)-(\d+)$/.exec(shape);
    assert.ok(match, 'Regional quota accounting needs a reviewed GKE machine family');
    assert.ok(['pd-balanced', 'pd-ssd'].includes(config.diskType), 'Unreviewed GKE boot disk class');
    const cpu = Number(match[2]),
      disk = Number(config.diskSizeGb);
    assert.ok(Number.isSafeInteger(cpu) && cpu > 0 && Number.isSafeInteger(disk) && disk > 0);
    // EK is GKE's elastic node shape. Budget its entire advertised CPU count
    // against the shared CPUS pool observed in this installation's quota denial.
    const metric = ['n2', 'n2d'].includes(match[1]) ? match[1].toUpperCase() + '_CPUS' : 'CPUS';
    shapes.set(shape, { cpu, disk: Math.max(shapes.get(shape)?.disk ?? 0, disk), metric });
  }
  return shapes;
}

export function regionalHeadroom({
  settings,
  production,
  clusters,
  region,
  review,
  sourceSha,
  buildRunId,
  now = Date.now(),
}) {
  const { projectId, productionExclusion } = settings;
  assert.equal(region.name, settings.region);
  assert.ok(
    region.selfLink?.endsWith('/projects/' + projectId + '/regions/' + settings.region),
    'Regional quota target changed',
  );
  const shapes = {};
  for (const [role, target] of [
    ['staging', settings],
    ['production', production],
  ]) {
    const cluster = clusters[role];
    assert.equal(cluster.name, target.clusterName);
    assert.equal(cluster.location, target.region);
    shapes[role] = poolShapes(cluster);
  }
  const policy = autoscalerPolicy(settings.policy);
  const counts = {
    stagingExecution: executionPoolLimit(policy),
    stagingServices: 1 + (production.proxyMinimum ?? 2),
    actor: 1,
    replacement: replacementHosts,
  };
  const credits = new Set();
  const demand = { CPUS: 0, SSD_TOTAL_GB: dataClaimsGiB };
  if (review) {
    assert.equal(review.protocol, 1);
    assert.deepEqual(
      review.target,
      {
        projectId,
        region: settings.region,
        stagingClusterUid: settings.clusterUid,
        productionClusterUid: productionExclusion.clusterUid,
        productionNamespaceUid: production.namespaceUid,
        sourceSha,
        buildRunId,
      },
      'Quota placement review is for a different release or target',
    );
    const age = now - Date.parse(review.observedAt);
    assert.ok(age >= 0 && age <= reviewLifetimeMs, 'Quota placement review is stale');
    // Older operator reviews included hypothetical production expansion.
    // Retain their readability without using that field as a staging credit.
    assert.deepEqual(
      Object.keys(review.groups)
        .filter((name) => name !== 'productionExecution')
        .sort(),
      Object.keys(counts).sort(),
      'Quota placement review is incomplete',
    );
  }
  const hosts = {};
  for (const [group, maximum] of Object.entries(counts)) {
    const eligible = new Map(shapes.staging);
    if (group === 'replacement') {
      for (const [name, size] of shapes.production) {
        eligible.set(name, { ...size, disk: Math.max(eligible.get(name)?.disk ?? 0, size.disk) });
      }
    }
    const placement = review?.groups[group];
    const observed = placement?.occupiedNodeUids ?? [];
    assert.ok(Array.isArray(observed) && observed.length <= maximum, 'Invalid occupied host inventory');
    if (group === 'actor' || group === 'replacement')
      assert.equal(observed.length, 0, 'Future actor and replacement hosts cannot be credited');
    for (const uid of observed) {
      assert.match(uid, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
      assert.ok(!credits.has(uid), 'An occupied host was credited twice');
      credits.add(uid);
    }
    const candidates = placement ? placement.machineTypes : [...eligible.keys()];
    assert.ok(Array.isArray(candidates) && candidates.length > 0, 'Quota placement review lacks a machine type');
    const sizes = candidates.map((shape) => {
      assert.ok(eligible.has(shape), 'Reviewed machine type is absent from the target cluster');
      return eligible.get(shape);
    });
    const additional = maximum - observed.length;
    hosts[group] = { maximum, occupied: observed.length, additional, machineTypes: candidates };
    demand.SSD_TOTAL_GB += additional * Math.max(...sizes.map((size) => size.disk));
    // Each eligible family must be able to admit the worst placement in its own
    // quota pool. Unused regional capacity is never subtracted from live usage.
    for (const metric of new Set(sizes.map((size) => size.metric))) {
      const largest = Math.max(...sizes.filter((size) => size.metric === metric).map((size) => size.cpu));
      demand[metric] = (demand[metric] ?? 0) + additional * largest;
    }
  }
  if (review?.ownedClaimsGiB !== undefined) {
    assert.ok(
      Number.isSafeInteger(review.ownedClaimsGiB) &&
        review.ownedClaimsGiB >= 0 &&
        review.ownedClaimsGiB <= dataClaimsGiB,
    );
    demand.SSD_TOTAL_GB -= review.ownedClaimsGiB;
  }
  const inspectDemand = (amounts) =>
    Object.entries(amounts).map(([metric, additional]) => {
      const rows = region.quotas?.filter((row) => row.metric === metric);
      assert.equal(rows?.length, 1, 'Missing or duplicate regional quota counter: ' + metric);
      const { usage, limit } = rows[0];
      assert.ok(
        Number.isFinite(usage) && usage >= 0 && Number.isFinite(limit) && limit >= 0,
        'Invalid regional quota counter',
      );
      return { metric, usage, limit, additional, shortfall: Math.max(0, usage + additional - limit) };
    });
  // The whole permitted overlap is a planning ceiling. It is not the amount
  // allocated by every rollout, and it must not prevent trying the ordinary
  // bounded provider qualification. Provider scheduling and its deadlines
  // still decide whether that particular operation can complete.
  const actorShapes = [...shapes.staging.values()];
  const initialDemand = {
    SSD_TOTAL_GB: dataClaimsGiB + Math.max(...actorShapes.map((shape) => shape.disk)),
  };
  for (const { metric, cpu } of actorShapes) {
    initialDemand[metric] = Math.max(initialDemand[metric] ?? 0, cpu);
  }
  if (review?.ownedClaimsGiB !== undefined) initialDemand.SSD_TOTAL_GB -= review.ownedClaimsGiB;
  return {
    projectId,
    region: settings.region,
    observedAt: new Date(now).toISOString(),
    reviewedPlacements: Boolean(review),
    planningUpperBound: { hosts, quotas: inspectDemand(demand) },
    initialProvisioning: { quotas: inspectDemand(initialDemand) },
  };
}

export class RegionalHeadroomError extends Error {
  constructor(quotas) {
    super(
      quotas
        .filter((q) => q.shortfall)
        .map(
          (q) =>
            q.metric +
            ' short by ' +
            q.shortfall +
            ' (usage ' +
            q.usage +
            ', additional ' +
            q.additional +
            ', limit ' +
            q.limit +
            ')',
        )
        .join(', '),
    );
    this.code = 'insufficient_regional_quota';
  }
}
