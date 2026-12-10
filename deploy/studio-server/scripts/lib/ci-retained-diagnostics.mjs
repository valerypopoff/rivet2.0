import { HA_BROWSER_STEPS } from './ha-browser-actions.mjs';
import { fileURLToPath } from 'node:url';
import { stagingOwnershipDiagnostic } from './staging-object-ownership.mjs';
import { resetDataDifference } from './retained-staging-maintenance.mjs';
const checkoutRoot = fileURLToPath(new URL('../../../../', import.meta.url)).replaceAll('\\', '/');
// Public CI evidence contains state and reason codes only. Kubernetes messages,
// command arguments, log bodies and environment values can contain credentials.
const token = (value) => (typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(value) ? value : null);
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const conditions = (value) =>
  (value ?? []).map((c) => ({ type: token(c.type), status: token(c.status), reason: token(c.reason) }));

/** Only counts and already completed milestones survive a failed journey. */
export function ciRetainedProgress(report) {
  if (!report) return undefined;
  return {
    traffic: Object.fromEntries(
      ['http', 'apps']
        .filter((key) => report[key])
        .map((key) => [
          key,
          {
            samples: count(report[key].samples),
            failures: Array.isArray(report[key].failures) ? count(report[key].failures.length) : null,
          },
        ]),
    ),
    ...(report.handoff
      ? {
          handoff: {
            responseEnded: report.handoff.responseEnded === true,
            responseBytes: count(report.handoff.responseBytes),
            recordingObserved: typeof report.handoff.recordingId === 'string' && report.handoff.recordingId.length > 0,
          },
        }
      : {}),
    idleObserved: report.idle?.retainedApplication?.phase === 'idle',
    primeIdleObserved: report.primeIdle?.phase === 'idle',
    reuseObserved: report.reuse?.previousReceiptVerified === true,
  };
}

export function ciRetainedDiagnostic(error, resources, events, profile, recoveryStep, recoveryObservation) {
  const message = String(error?.message ?? '');
  let metadataReader;
  for (const line of message.split(/\r?\n/)) {
    if (!line.startsWith('{"rivetStagingReaderError":')) continue;
    try {
      const value = JSON.parse(line);
      if (
        value.rivetStagingReaderError === 1 &&
        ['backend', 'web'].includes(value.reader) &&
        ['Error', 'AssertionError', 'TypeError', 'RangeError', 'SyntaxError'].includes(value.name) &&
        (value.site === null ||
          (Number.isSafeInteger(value.site?.line) &&
            value.site.line > 0 &&
            value.site.line <= 10000 &&
            Number.isSafeInteger(value.site?.column) &&
            value.site.column > 0 &&
            value.site.column <= 10000))
      )
        metadataReader = {
          reader: value.reader,
          name: value.name,
          site: value.site && { line: value.site.line, column: value.site.column },
          ...([
            'database-connect',
            'table-inventory',
            'table-rows',
            'action-ownership',
            'database-close',
            'bucket-inventory',
            'object-inventory',
            'inventory-serialization',
          ].includes(value.context?.stage)
            ? {
                context: {
                  stage: value.context.stage,
                  table: /^[a-z][a-z0-9_]{0,62}$/.test(value.context.table ?? '') ? value.context.table : null,
                  ...Object.fromEntries(
                    ['rows', 'totalRows', 'objects'].map((key) => [key, count(value.context[key])]),
                  ),
                  ...(value.context.stage === 'inventory-serialization'
                    ? {
                        bytes:
                          Number.isSafeInteger(value.context.bytes) &&
                          value.context.bytes >= 0 &&
                          value.context.bytes <= 64 * 1024 * 1024
                            ? value.context.bytes
                            : null,
                        limitBytes: 2 * 1024 * 1024,
                      }
                    : {}),
                },
              }
            : {}),
        };
    } catch {
      /* A malformed diagnostic cannot replace the original failure. */
    }
  }
  const category =
    error?.code === 'RIVET_COMMAND_OUTPUT_LIMIT'
      ? 'output-limit'
      : metadataReader
        ? 'metadata-read'
        : /validate-values\.yaml/.test(message)
          ? 'chart-validation'
          : /timed out|timeout|deadline exceeded|context deadline|aborted/i.test(message)
            ? 'deadline'
            : /unauthorized|forbidden/i.test(message)
              ? 'access'
              : /assert/i.test(error?.name ?? '')
                ? 'assertion'
                : 'command-or-runtime';
  const items = resources?.items;
  if (!Array.isArray(items) || items.length > 256 || resources.metadata?.continue)
    throw Error('Incomplete diagnostic inventory');
  const warnings = events?.items;
  if (!Array.isArray(warnings) || warnings.length > 256 || events.metadata?.continue)
    throw Error('Incomplete diagnostic events');
  let startup;
  const seen = new Set();
  for (let cause = error; cause && !seen.has(cause) && seen.size < 8; cause = cause.cause) {
    seen.add(cause);
    if (cause.haBrowserStartup) {
      startup = cause.haBrowserStartup;
      break;
    }
  }
  const result = {
    ...(startup
      ? {
          browserStartup: {
            stage: ['launch', 'context', 'observers', 'authentication', 'dashboard', 'build', 'ready'].includes(
              startup.stage,
            )
              ? startup.stage
              : null,
            elapsedMs: count(startup.elapsedMs),
            status:
              Number.isInteger(startup.authentication?.status) &&
              startup.authentication.status >= 100 &&
              startup.authentication.status <= 599
                ? startup.authentication.status
                : null,
            cookie: startup.authentication?.cookie === true,
            controls: Object.fromEntries(
              ['login', 'recordings', 'statistics', 'unavailable'].map((key) => [
                key,
                startup.controls?.[key] === true,
              ]),
            ),
          },
        }
      : {}),

    ...(stagingOwnershipDiagnostic(error) ? { ownership: stagingOwnershipDiagnostic(error) } : {}),
    ...(resetDataDifference(error) ? { dataDifference: resetDataDifference(error) } : {}),
    ...(recoveryStep ? { recoveryStep: token(recoveryStep) } : {}),
    ...(recoveryObservation
      ? {
          recovery: {
            outcome: [
              'rejected-before-delete',
              'delete-unacknowledged',
              'unexpected-after-acknowledgement',
              'resolved-without-injection',
              'resume-failed',
            ].includes(recoveryObservation.outcome)
              ? recoveryObservation.outcome
              : null,
            deleteRequests: count(recoveryObservation.deleteRequests),
            deleteAcknowledgements: count(recoveryObservation.deleteAcknowledgements),
            journal: recoveryObservation.journal?.unavailable
              ? { unavailable: true }
              : {
                  phase: ['prepared', 'settling', 'settled', 'deleting', 'cleaned', 'complete'].includes(
                    recoveryObservation.journal?.phase,
                  )
                    ? recoveryObservation.journal.phase
                    : null,
                  namespaceDeleteIssued: recoveryObservation.journal?.namespaceDeleteIssued === true,
                  lockReleaseIssued: recoveryObservation.journal?.lockReleaseIssued === true,
                },
            ...Object.fromEntries(
              ['namespace', 'application', 'lock'].map((name) => [
                name,
                recoveryObservation[name]?.unavailable
                  ? { unavailable: true }
                  : {
                      present: recoveryObservation[name]?.present === true,
                      expectedUid: recoveryObservation[name]?.expectedUid === true,
                      deleting: recoveryObservation[name]?.deleting === true,
                    },
              ]),
            ),
          },
        }
      : {}),
    ...(HA_BROWSER_STEPS.includes(error?.haBrowserAction?.step)
      ? {
          browserAction: {
            step: error.haBrowserAction.step,
            controls: Object.fromEntries([
              ...[
                'present',
                'visible',
                'enabled',
                'busy',
                'running',
                'receivesPointer',
                'projectMenu',
                'reconnecting',
                'unavailable',
              ].map((key) => [key, error.haBrowserAction.controls?.[key] === true]),
              ...['outerDialogs', 'editorDialogs'].map((key) => [key, count(error.haBrowserAction.controls?.[key])]),
            ]),
          },
        }
      : {}),
    ...(profile
      ? {
          retainedProfile: {
            phase: token(profile.phase),
            waitingFor: token(profile.waitingFor),
            policyMatches: profile.policyMatches === true,
            sampleCurrent: profile.sampleCurrent === true,
            minimum: count(profile.minimum),
            replicas: count(profile.replicas),
            expectedReplicas: count(profile.expectedReplicas),
          },
        }
      : {}),
    error: {
      name: token(error?.name),
      category,
      ...(metadataReader ? { metadataReader } : {}),
      ...(Number.isInteger(error?.haHandoffStatus) && error.haHandoffStatus >= 100 && error.haHandoffStatus <= 599
        ? { httpStatus: error.haHandoffStatus }
        : {}),
      browserOperation: /^(page|locator|browserType)\.[a-zA-Z]+(?=:)/.exec(message)?.[0] ?? null,
      // Only code locations from this checked-out repository; no message,
      // argument, URL query or arbitrary stack text reaches public evidence.
      sites: [
        ...String(error?.stack ?? '')
          .replaceAll('\\', '/')
          .replaceAll(checkoutRoot, '/app/')
          .matchAll(/(?:file:\/\/)?\/app\/((?:deploy|scripts)\/[a-zA-Z0-9_./-]+\.mjs):(\d+):(\d+)/g),
      ]
        .slice(0, 8)
        .map(([, file, line, column]) => ({ file, line: Number(line), column: Number(column) })),
    },
    ...(error?.haBrowserObservation
      ? {
          browser: {
            ...Object.fromEntries(
              ['bound', 'started', 'paused', 'completed', 'invalidBinding'].map((key) => [
                key,
                error.haBrowserObservation[key] === true,
              ]),
            ),
            ...Object.fromEntries(
              [
                'sentRuns',
                'sentResumes',
                'saveResponses',
                'saveFailures',
                'ownerDiscoveryResponses',
                'ownerDiscoveryFailures',
                'readySockets',
                'recordings',
              ].map((key) => [key, count(error.haBrowserObservation[key])]),
            ),
          },
        }
      : {}),
    resources: items.map((r) => ({
      kind: token(r.kind),
      name: token(r.metadata?.name),
      replicas: count(r.spec?.replicas),
      ready: count(r.status?.readyReplicas),
      generation: count(r.metadata?.generation),
      observedGeneration: count(r.status?.observedGeneration),
      phase: token(r.status?.phase),
      conditions: conditions(r.status?.conditions),
      containers: [...(r.status?.initContainerStatuses ?? []), ...(r.status?.containerStatuses ?? [])].map((c) => ({
        name: token(c.name),
        ready: c.ready === true,
        restarts: count(c.restartCount),
        waiting: token(c.state?.waiting?.reason),
        terminated: token(c.state?.terminated?.reason),
        exitCode: count(c.state?.terminated?.exitCode),
      })),
    })),
    warnings: warnings.map((e) => ({
      kind: token(e.involvedObject?.kind),
      name: token(e.involvedObject?.name),
      reason: token(e.reason),
      causes: [
        ['insufficient-cpu', /Insufficient cpu/i],
        ['insufficient-memory', /Insufficient memory/i],
        ['disk-pressure', /Insufficient ephemeral-storage|disk pressure/i],
        ['taint', /untolerated taint/i],
        ['placement', /affinity|topology spread|node selector/i],
        ['image-pull', /pull image|pulling image/i],
        ['readiness', /readiness probe failed/i],
        ['startup', /startup probe failed/i],
        ['volume', /mount|volume/i],
        ['access', /unauthorized|forbidden/i],
      ]
        .filter(([, pattern]) => pattern.test(e.message ?? ''))
        .map(([cause]) => cause),
    })),
  };
  if (Buffer.byteLength(JSON.stringify(result)) > 128 * 1024) throw Error('Diagnostic byte bound exceeded');
  return result;
}

export async function collectCiRetainedDiagnostic(gate, error) {
  const primary = ciRetainedDiagnostic(
    error,
    { items: [] },
    { items: [] },
    gate.lastRetainedProfileObservation,
    gate.retainedRecoveryStep,
    gate.retainedRecoveryObservation,
  );
  try {
    const [resources, events] = await Promise.all([
      gate.kube([
        'get',
        'pods,jobs,deployments,statefulsets',
        '-l',
        `app.kubernetes.io/instance=${gate.config.release}`,
        '-o',
        'json',
        '--request-timeout=10s',
      ]),
      gate.kube(['get', 'events', '--field-selector=type=Warning', '-o', 'json', '--request-timeout=10s']),
    ]);
    const observed = ciRetainedDiagnostic(
      error,
      JSON.parse(resources.stdout),
      JSON.parse(events.stdout),
      gate.lastRetainedProfileObservation,
      gate.retainedRecoveryStep,
      gate.retainedRecoveryObservation,
    );
    return { ...primary, resources: observed.resources, warnings: observed.warnings };
  } catch {
    return { ...primary, unavailable: true }; // Optional collection cannot erase the first failure.
  }
}
