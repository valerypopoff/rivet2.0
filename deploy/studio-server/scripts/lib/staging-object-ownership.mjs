import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const reasons = new Map([
  ['workflow-precommit-blob-cleanup', ['revisions']],
  ['workflow-project-deletion', ['revisions', 'recordings']],
  ['workflow-recording-deletion', ['recordings']],
  ['workflow-recording-retention', ['recordings']],
  ['workflow-recording-snapshot-retention', ['recording-project-snapshots']],
  ['workflow-recording-recompression', ['recordings']],
  ['workflow-stale-upload-reconciliation', ['revisions', 'recordings', 'recording-project-snapshots']],
]);
const statuses = ['pending', 'blocked', 'completed'];
export const stagingConfigurationTables = new Set([
  'app_settings',
  'managed_workflow_schema_migrations',
  'rivet_schedule_installation',
  'runtime_library_activation',
  'workflow_recording_project_compaction',
]);

// This recognizes storage shapes, not ownership. The independent creation
// receipt and matching live catalog path below establish the project scope.
export function stagingArtifactIdentity(key, prefix = 'workflows/') {
  if (
    typeof prefix !== 'string' ||
    !prefix.endsWith('/') ||
    prefix.length > 1024 ||
    prefix
      .slice(0, -1)
      .split('/')
      .some((p) => !p || p === '.' || p === '..' || p.includes('\\'))
  )
    return null;
  if (typeof key !== 'string' || key.length > 4096 || !key.startsWith(prefix)) return null;
  const parts = key.slice(prefix.length).split('/');
  if (parts.length !== 4 || parts.some((p) => !p || p !== p.trim() || p.includes('\\'))) return null;
  const [project, collection, id, stored] = parts;
  if (!uuid.test(project) || !(uuid.test(id) || (/^\d{13}-/.test(id) && uuid.test(id.slice(14))))) return null;
  let file = stored;
  const marker = stored.indexOf('.artifact-v1.');
  if (marker !== -1) {
    file = stored.slice(0, marker);
    const descriptor = /^\.artifact-v1\.[a-f0-9]{64}\.(\d+)\.(\d+)\.(identity|gzip|br)$/.exec(stored.slice(marker));
    if (!descriptor) return null;
    const sizes = descriptor.slice(1, 3).map(Number);
    if (!sizes.every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 100 * 1024 * 1024)) return null;
    if (descriptor[3] === 'identity' && sizes[0] !== sizes[1]) return null;
  }
  const generation = /^recording\.([a-f0-9-]{36})\.rivet-recording$/.exec(file);
  const allowed =
    collection === 'revisions'
      ? uuid.test(id) && ['project.rivet-project', 'dataset.rivet-data'].includes(file)
      : collection === 'recordings'
        ? ['recording.rivet-recording', 'replay.rivet-project', 'replay.rivet-data'].includes(file) ||
          (generation && uuid.test(generation[1]))
        : collection === 'recording-project-snapshots' &&
          uuid.test(id) &&
          marker !== -1 &&
          file === 'replay.rivet-project';
  return allowed ? { project, collection } : null;
}

export function liveStagingProjectScopes(snapshot, record) {
  const folder = record.fixtureFolder;
  if (!folder?.namespaceId || folder.relativePath !== record.operation.operationId) return new Set();
  return new Set(
    (record.fixtureCreations ?? []).flatMap(({ kind, receipt }) => {
      if (kind !== 'project' || !uuid.test(receipt?.id ?? '') || typeof receipt.relativePath !== 'string') return [];
      const [parent, file, ...extra] = receipt.relativePath.split('/');
      if (parent !== folder.relativePath || !file?.endsWith('.rivet-project') || extra.length) return [];
      return snapshot.tables.workflows?.some(
        (row) => row.workflow_id === receipt.id && row.relative_path === receipt.relativePath,
      )
        ? [receipt.id]
        : [];
    }),
  );
}

export function stagingOwnershipDiagnostic(error) {
  const d = error?.stagingOwnership;
  if (d?.protocol !== 1) return undefined;
  if (d.code === 'changed-configuration')
    return {
      protocol: 1,
      code: d.code,
      table: stagingConfigurationTables.has(d.table) ? d.table : null,
      rowHash: /^[a-f0-9]{64}$/.test(d.rowHash ?? '') ? d.rowHash : null,
      ...Object.fromEntries(
        ['baselineRows', 'currentRows'].map((key) => [
          key,
          Number.isSafeInteger(d[key]) && d[key] >= 0 && d[key] <= 10000 ? d[key] : null,
        ]),
      ),
    };
  if (d.code === 'unreferenced-stored-object')
    return {
      protocol: 1,
      code: d.code,
      keyHash: /^[a-f0-9]{64}$/.test(d.keyHash ?? '') ? d.keyHash : null,
      family: ['web-assets', 'revisions', 'recordings', 'recording-project-snapshots'].includes(d.family)
        ? d.family
        : 'other',
      objectCount:
        Number.isSafeInteger(d.objectCount) && d.objectCount >= 0 && d.objectCount <= 20000 ? d.objectCount : null,
      ...Object.fromEntries(
        [
          'acknowledgedBaseline',
          'baselineReference',
          'liveReference',
          'historicalReference',
          'currentAsset',
          'baselineAsset',
        ].map((key) => [key, d[key] === true]),
      ),
    };
  if (d.code !== 'unowned-deletion-object') return undefined;
  return {
    protocol: 1,
    code: d.code,
    table: 'managed_object_deletion_outbox',
    keyHash: /^[a-f0-9]{64}$/.test(d.keyHash ?? '') ? d.keyHash : null,
    domain: reasons.has(d.domain) ? d.domain : null,
    status: statuses.includes(d.status) ? d.status : null,
    objectCount:
      Number.isSafeInteger(d.objectCount) && d.objectCount >= 0 && d.objectCount <= 20000 ? d.objectCount : null,
    ...Object.fromEntries(
      ['liveReference', 'historicalReference', 'projectScope', 'knownShape'].map((k) => [k, d[k] === true]),
    ),
  };
}

export function assertOwnedStagingOutbox(row, { prefix, references, historyObjects, projectScopes }) {
  const key = row.objects?.length === 1 ? row.objects[0] : null;
  const identity = stagingArtifactIdentity(key, prefix);
  const liveReference = references.has(key),
    historicalReference = historyObjects.has(key);
  const projectScope = identity !== null && projectScopes.has(identity.project);
  const knownReason = reasons.has(row.domain),
    knownState = statuses.includes(row.status);
  if (
    knownReason &&
    knownState &&
    typeof key === 'string' &&
    (liveReference || historicalReference || (projectScope && reasons.get(row.domain).includes(identity.collection)))
  )
    return;
  const error = new assert.AssertionError({
    message: 'Unowned object deletion request',
    actual: false,
    expected: true,
  });
  error.stagingOwnership = {
    protocol: 1,
    code: 'unowned-deletion-object',
    domain: row.domain,
    status: row.status,
    keyHash: typeof key === 'string' ? createHash('sha256').update(key).digest('hex') : null,
    objectCount: row.objects?.length,
    liveReference,
    historicalReference,
    projectScope,
    knownShape: identity !== null,
  };
  throw error;
}
