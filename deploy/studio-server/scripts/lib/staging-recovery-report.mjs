import assert from 'node:assert/strict';
import { qualificationHash } from './runtime-qualification-execution.mjs';
import { blockingObservationResults } from './qualification-phase-summary.mjs';
import { providerFailureObservation, publicProviderFailure } from './provider-progress.mjs';
import { stagingCleanupStatus } from './staging-recovery-contract.mjs';

// Positive observations only. A PVC is not proof of the identity, contents
// or absence of its backing cloud disk. Never return object specs or Secrets.
export async function inspectQuarantineResources(get, namespace) {
  const groups = [
    ['/api/v1', 'persistentvolumeclaims', 'PersistentVolumeClaim'],
    ['/apis/gateway.networking.k8s.io/v1', 'httproutes', 'HTTPRoute'],
    ['/apis/apps/v1', 'deployments', 'Deployment'],
    ['/apis/apps/v1', 'statefulsets', 'StatefulSet'],
  ];
  return (
    await Promise.all(
      groups.map(async ([api, resource, kind]) => {
        const list = await get(`${api}/namespaces/${namespace}/${resource}?limit=128`);
        assert.ok(
          list?.kind === kind + 'List' &&
            !list.metadata?.continue &&
            Array.isArray(list.items) &&
            list.items.length <= 128,
          'Incomplete quarantine resource inventory',
        );
        return list.items
          .map((item) => {
            if (item.kind !== undefined) assert.equal(item.kind, kind);
            assert.equal(item.metadata.namespace, namespace);
            const { name, uid } = item.metadata;
            assert.ok(name && uid);
            return {
              kind,
              name,
              uid,
              ...(kind === 'PersistentVolumeClaim'
                ? {
                    volumeName: item.spec?.volumeName ?? null,
                    requestedStorage: item.spec?.resources?.requests?.storage ?? null,
                  }
                : {}),
            };
          })
          .sort((a, b) => a.name.localeCompare(b.name));
      }),
    )
  ).flat();
}

export function elapsed(start, end) {
  const ms = Date.parse(end) - Date.parse(start);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

// Runs after admission. A late coordinator failure does not change a verified
// qualification result. In particular, never inspect the installation following
// a lock release whose acknowledgement may have been lost.
export async function saveStagingFailureReport({
  operation,
  state,
  step,
  detectedAt,
  reportedFailure,
  observe,
  save,
  publish,
}) {
  const terminal = state?.phase === 'terminal' ? state : undefined;
  const observation = step === 'qualification' ? await observe?.().catch(() => undefined) : undefined;
  const report = {
    operationId: operation.operationId,
    inputHash: operation.inputHash,
    originalTerminalHash: terminal ? qualificationHash(terminal) : null,
    namespaceUid: observation?.record?.namespaceUid ?? null,
    coordinatorStep: step,
    retainedDisposition: state?.retainedDisposition ?? null,
    cleanupVerified: state?.cleanupVerified ?? null,
    // A passing terminal in memory can still fail its durable write or result validation.
    qualificationPassed:
      terminal?.outcome === 'failed' ? false : terminal?.outcome === 'passed' && step !== 'qualification' ? true : null,
    resetAuthorized: false,
    ...stagingRecoveryReport(
      operation,
      {
        ...state,
        failedPhase: state?.failedPhase ?? state?.cleanupFailedPhase ?? step,
        failureDetectedAt: state?.failureDetectedAt ?? detectedAt,
      },
      { ...observation, reportedFailure },
    ),
  };
  const bytes = Buffer.from(JSON.stringify(report, null, 2) + '\n');
  // Both copies have the same bytes. Either store can fail independently.
  const [local, archive] = await Promise.allSettled([save(bytes), publish?.(bytes)]);
  return { step, local: local.status === 'fulfilled', archived: !!publish && archive.status === 'fulfilled' };
}

// A diagnostic can describe incomplete evidence. It never grants authority to act.
export function stagingRecoveryReport(
  operation,
  terminal,
  { record, resources, reportedFailure, actorObservation } = {},
) {
  const workerFailures = (record?.workers ?? []).flatMap((w) => {
    const f = providerFailureObservation(w);
    return f ? [{ ...f, phase: w.phase }] : [];
  });
  const phase = terminal.failedPhase ?? terminal.cleanupFailedPhase;
  const firstFailure = [
    ...workerFailures,
    ...[terminal.firstFailure, reportedFailure].flatMap((failure) => {
      const check = publicProviderFailure(failure);
      return check && Number.isFinite(Date.parse(failure.at))
        ? [{ ...check, phase: failure.phase ?? phase, at: failure.at }]
        : [];
    }),
    ...(Number.isFinite(Date.parse(terminal.failureDetectedAt)) ? [{ phase, at: terminal.failureDetectedAt }] : []),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0] ?? { phase, at: null };

  const acceptedWorkSettled =
    terminal.phaseResults?.settle === 'passed' || record?.acceptedWorkSettled === true ? true : null;
  const fixtureCreations =
    record?.fixtureCreations?.map(({ kind, requestId, fileName, relativePath, version, receipt }) => ({
      kind,
      requestId,
      ...(kind === 'project' ? { fileName } : { relativePath, version }),
      receipt: !receipt
        ? null
        : kind === 'project'
          ? { id: receipt.id, relativePath: receipt.relativePath, revisionId: receipt.revisionId }
          : { id: receipt.id },
    })) ?? null;
  const quarantined =
    terminal.retainedDisposition === 'quarantined' || record?.retainedCleanup?.phase === 'quarantined';
  const cleanDisposition =
    !quarantined &&
    terminal.cleanupVerified === true &&
    ['idle', 'not-acquired'].includes(terminal.retainedDisposition);
  return {
    firstFailure,
    ...(actorObservation ? { actorObservation } : {}),
    ...(record?.operation?.recovery
      ? {
          recovery: {
            ...stagingCleanupStatus(record),
            deadline: record.recovery?.deadline ?? null,
            originalAdmissionClosed: record.globalFinalization?.state === 'closed',
            nextReleaseEligible: false,
            hold: record.recovery?.hold ?? null,
          },
        }
      : {}),
    ...(operation.requestContinuityProfile && operation.qualification?.tier === 'focused'
      ? { checks: blockingObservationResults(terminal, firstFailure, operation) }
      : {}),
    acceptedWorkSettled,
    resources: resources ?? null,
    fixtureCreations,
    provenance: record?.dataProvenance ?? null,
    ...(record?.fixtureFolderIntent && !record.fixtureFolder
      ? { fixtureFolderRequestId: record.fixtureFolderIntent }
      : {}),
    fixtureFolder: record?.fixtureFolder
      ? { id: record.fixtureFolder.namespaceId, path: record.fixtureFolder.relativePath }
      : null,
    stagingDurationMs: elapsed(terminal.startedAt, terminal.finishedAt),
    blockers: [
      ...(cleanDisposition
        ? ['verify coordinator evidence and original lock outcome before reuse']
        : [quarantined ? 'quarantined' : 'retained staging disposition requires verification']),
      ...(!acceptedWorkSettled ? ['accepted work settlement is unconfirmed'] : []),
      ...(record?.workers?.some((w) => !w.closed) || record?.processes?.some((p) => p.state !== 'settled')
        ? ['provider writers have not all been confirmed stopped']
        : []),
      ...(fixtureCreations?.some((i) => !i.receipt) ? ['fixture write acknowledgement is missing; do not replay'] : []),
      ...(record?.fixtureFolderIntent && !record.fixtureFolder
        ? ['fixture folder acknowledgement is missing; do not replay']
        : []),
      ...(!cleanDisposition
        ? [
            ...(!resources ? ['current resource inventory is unconfirmed'] : []),
            'current data and physical ownership require independent verification',
            'a reset requires separate approval and verified cleanup',
          ]
        : []),
    ],
  };
}
