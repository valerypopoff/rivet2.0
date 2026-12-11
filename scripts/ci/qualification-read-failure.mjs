import fs from 'node:fs/promises';
import path from 'node:path';
import { recoveryPreservationDifference } from '../../deploy/studio-server/scripts/lib/retained-staging-reuse-maintenance.mjs';
import { retainedHistoryTables } from '../../deploy/studio-server/scripts/lib/retained-data-history.mjs';
import { stagingOwnershipDiagnostic } from '../../deploy/studio-server/scripts/lib/staging-object-ownership.mjs';
import {
  stagingReadFailureDiagnostic,
  sanitizeStagingReadFailure,
} from '../../deploy/studio-server/scripts/lib/staging-data-provenance.mjs';

const reasons = Object.freeze({
  OPERATOR_READ_DEADLINE: 'deadline-expired',
  OPERATOR_READ_CANCELLED: 'caller-cancelled',
  OPERATOR_READ_OUTPUT_LIMIT: 'output-limit',
  OPERATOR_READ_RESPONSE: 'invalid-response',
  OPERATOR_READ_LAUNCH: 'launch-failed',
  OPERATOR_READ_BUDGET: 'invalid-budget',
  OPERATOR_READ_UNSETTLED: 'settlement-unconfirmed',
});
export function operatorReadError(code, action, cause) {
  const error = new Error('Read-only operator helper stopped: ' + (reasons[code] ?? 'read-failed'), { cause });
  error.code = code;
  error.admissionPhase = action;
  if (code === 'OPERATOR_READ_DEADLINE') error.name = 'DeadlineExpiredError';
  if (code === 'OPERATOR_READ_CANCELLED') error.name = 'AbortError';
  return error;
}

const digest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const count = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 50000;
function preservationDetail(value) {
  if (value?.protocol !== 1) return;
  if (
    value.code === 'preserved-rows-changed' &&
    retainedHistoryTables.has(value.table) &&
    ['baselineRows', 'currentRows', 'unmatchedRows'].every((key) => count(value[key])) &&
    Array.isArray(value.rowHashes) &&
    value.rowHashes.length <= 8 &&
    value.rowHashes.every(digest)
  )
    return {
      protocol: 1,
      code: value.code,
      table: value.table,
      baselineRows: value.baselineRows,
      currentRows: value.currentRows,
      unmatchedRows: value.unmatchedRows,
      rowHashes: [...value.rowHashes],
    };
  if (
    value.code === 'preserved-object-changed' &&
    ['keyHash', 'previousHash', 'currentHash'].every((key) => digest(value[key]))
  )
    return {
      protocol: 1,
      code: value.code,
      keyHash: value.keyHash,
      previousHash: value.previousHash,
      currentHash: value.currentHash,
    };
}
export function safeReadFailure(error, action) {
  const carried = error?.readerFailure;
  const phase = carried?.phase ?? error?.admissionPhase;
  const kind = carried?.kind ?? error?.name;
  const result = {
    phase:
      typeof phase === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(phase)
        ? phase
        : /^[a-z][a-z0-9-]{0,63}$/.test(action)
          ? action
          : 'inspection',
    kind: [
      'DeadlineExpiredError',
      'TimeoutError',
      'AbortError',
      'KubernetesResponseError',
      'AssertionError',
      'TypeError',
      'RangeError',
      'SyntaxError',
      'Error',
    ].includes(kind)
      ? kind
      : 'Error',
  };
  const reason = carried
    ? carried.reason
    : reasons[error?.code] ??
      (kind === 'DeadlineExpiredError' ? 'deadline-expired' : kind === 'AbortError' ? 'caller-cancelled' : undefined);
  if (Object.values(reasons).includes(reason)) result.reason = reason;
  const status = carried?.status ?? error?.status;
  if (Number.isInteger(status) && status >= 100 && status <= 599) result.status = status;
  const input = carried?.request ?? error?.admissionRead;
  if (
    input &&
    input.method === 'GET' &&
    [
      'namespaces',
      'configmaps',
      'pods',
      'services',
      'secrets',
      'deployments',
      'statefulsets',
      'replicasets',
      'other',
    ].includes(input.resource)
  ) {
    const request = { method: 'GET', resource: input.resource };
    for (const name of ['allowanceMs', 'elapsedMs', 'remainingMs'])
      if (Number.isFinite(input[name]) && input[name] >= 0 && input[name] <= 300000) request[name] = input[name];
    if (typeof input.parentExpired === 'boolean') request.parentExpired = input.parentExpired;
    result.request = request;
  }
  const preservation = preservationDetail(carried?.preservation ?? recoveryPreservationDifference(error));
  const ownership = stagingOwnershipDiagnostic({
    stagingOwnership: carried?.ownership ?? stagingOwnershipDiagnostic(error),
  });
  const metadata = sanitizeStagingReadFailure(carried?.metadata ?? stagingReadFailureDiagnostic(error));
  if (preservation) result.preservation = preservation;
  if (ownership) result.ownership = ownership;
  if (metadata) result.metadata = metadata;
  if (carried?.settlement === 'unconfirmed' || error?.code === 'OPERATOR_READ_UNSETTLED')
    result.settlement = 'unconfirmed';
  if (carried?.diagnosticWriteFailed === true) result.diagnosticWriteFailed = true;
  return result;
}

export function readFailure(reply, action) {
  const error = new Error('Installed read denied: ' + action);
  error.readerFailure = safeReadFailure({ readerFailure: reply?.failure }, action);
  error.name = error.readerFailure.kind;
  error.admissionPhase = error.readerFailure.phase;
  error.status = error.readerFailure.status;
  error.admissionRead = error.readerFailure.request;
  const code = Object.keys(reasons).find((key) => reasons[key] === error.readerFailure.reason);
  if (code) error.code = code;
  if (error.readerFailure.settlement === 'unconfirmed') error.code = 'OPERATOR_READ_UNSETTLED';
  return error;
}

export async function saveReadFailure(error, action, { directory, deadline, write = fs.writeFile }) {
  const failure = safeReadFailure(error, action);
  try {
    deadline.check();
    await deadline.run(() =>
      write(path.join(directory, failure.phase + '-failure-' + Date.now() + '.private.json'), JSON.stringify(failure), {
        flag: 'wx',
        mode: 0o600,
        signal: deadline.signal,
      }),
    );
  } catch {
    failure.diagnosticWriteFailed = true;
  }
  return failure;
}

export function operatorReadValue(reply, action) {
  if (!reply || Array.isArray(reply) || typeof reply.ok !== 'boolean')
    throw operatorReadError('OPERATOR_READ_RESPONSE', action);
  if (reply?.ok !== true) throw readFailure(reply, action);
  return reply.value;
}

export function operatorReadUnsettled(cause, action) {
  const error = operatorReadError('OPERATOR_READ_UNSETTLED', action, cause);
  error.readerFailure = { ...safeReadFailure(cause ?? error, action), settlement: 'unconfirmed' };
  return error;
}
