import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertImageOrigins } from './component-image-origin.mjs';
import { releaseToolingSource } from './release-tooling.mjs';
import { recordingStorageContract, assertRecordingStorageUpgrade } from './recording-storage-contract.mjs';
import { assertIntegrationReleaseEvidence } from './ci-integration-validation.mjs';
import {
  assertHaReleaseEvidence,
  assertRuntimeControlEvidence,
  assertRuntimeAutoscalingEvidence,
} from './ha-release-evidence.mjs';

export const STUDIO_SERVER_RELEASE_MANIFEST_VERSION = 2;
export const STUDIO_SERVER_LEGACY_RELEASE_MANIFEST_VERSION = 1;
export const STUDIO_SERVER_RELEASE_IMAGE_COMPONENTS = ['proxy', 'web', 'api', 'executor'];

/** Like the schema contract, this belongs to the application being built,
 * not the possibly newer checkout supplying release tooling. */
export function readRecordingStorageReleaseContract(rootDir) {
  const file = path.join(rootDir, 'packages/studio-server-bootstrap/recording-storage.mjs');
  if (!fs.existsSync(file)) return undefined;
  const source = fs.readFileSync(file, 'utf8');
  const encoding = source.match(/^export const DEFAULT_MANAGED_RECORDING_ENCODING = '(gzip|br)';$/m)?.[1];
  const protocol = source.match(/^export const RECORDING_STORAGE_COORDINATION_PROTOCOL = (\d+);$/m)?.[1];
  if (!encoding || protocol !== '1') throw Error('Unsupported application recording storage contract.');
  return recordingStorageContract({
    readableEncodings: ['identity', 'gzip', 'br'],
    writableEncodings: encoding === 'br' ? ['identity', 'gzip', 'br'] : ['identity', 'gzip'],
    coordinationProtocol: 1,
  });
}

const digestPattern = /^sha256:[a-f0-9]{64}$/;
const sourceShaPattern = /^[a-f0-9]{40}$/;

function requiredString(value, description) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`[studio-server-release-manifest] ${description} is required`);
  }
  return value.trim();
}

function positiveInteger(value, description) {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`[studio-server-release-manifest] ${description} must be a positive integer`);
  }
  return value;
}

function sha256Digest(value, description) {
  const digest = requiredString(value, description).toLowerCase();
  if (!digestPattern.test(digest)) {
    throw new Error(`[studio-server-release-manifest] ${description} must be a sha256 digest`);
  }
  return digest;
}

function assertTimestamp(value, description) {
  const timestamp = requiredString(value, description);
  if (!Number.isFinite(Date.parse(timestamp))) {
    throw new Error(`[studio-server-release-manifest] ${description} must be an ISO timestamp`);
  }
  return timestamp;
}

function assertEvidence(value, description) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`[studio-server-release-manifest] ${description} is required`);
  }
  return {
    workflow: requiredString(value.workflow, `${description}.workflow`),
    runId: requiredString(value.runId, `${description}.runId`),
    runAttempt: positiveInteger(value.runAttempt, `${description}.runAttempt`),
  };
}

function assertImages(images) {
  if (!images || typeof images !== 'object' || Array.isArray(images)) {
    throw new Error('[studio-server-release-manifest] images is required');
  }

  const normalized = {};
  for (const component of STUDIO_SERVER_RELEASE_IMAGE_COMPONENTS) {
    const image = images[component];
    if (!image || typeof image !== 'object' || Array.isArray(image)) {
      throw new Error(`[studio-server-release-manifest] images.${component} is required`);
    }
    const repository = requiredString(image.repository, `images.${component}.repository`);
    const digest = sha256Digest(image.digest, `images.${component}.digest`);
    normalized[component] = { repository, digest };
  }
  return normalized;
}

function assertLineage(lineage) {
  if (!lineage || typeof lineage !== 'object' || Array.isArray(lineage)) {
    throw new Error('[studio-server-release-manifest] lineage is required');
  }
  if (lineage.predecessor === null) {
    if (lineage.publicationHead !== undefined)
      throw Error('An explicit publication head requires an installed predecessor.');
    return { predecessor: null };
  }

  const predecessor = lineage.predecessor;
  if (!predecessor || typeof predecessor !== 'object' || Array.isArray(predecessor)) {
    throw new Error('[studio-server-release-manifest] lineage.predecessor must be a release reference or null');
  }
  const sourceSha = requiredString(predecessor.sourceSha, 'lineage.predecessor.sourceSha').toLowerCase();
  if (!sourceShaPattern.test(sourceSha)) {
    throw new Error('[studio-server-release-manifest] lineage.predecessor.sourceSha must be a 40-character Git commit');
  }
  return {
    predecessor: {
      manifestDigest: sha256Digest(predecessor.manifestDigest, 'lineage.predecessor.manifestDigest'),
      sourceSha,
      managedWorkflowSchemaVersion: positiveInteger(
        predecessor.managedWorkflowSchemaVersion,
        'lineage.predecessor.managedWorkflowSchemaVersion',
      ),
      images: assertImages(predecessor.images),
    },
    ...(lineage.publicationHead !== undefined
      ? { publicationHead: assertLineage({ predecessor: lineage.publicationHead }).predecessor }
      : {}),
  };
}

function stableJsonValue(value) {
  if (Array.isArray(value)) return value.map(stableJsonValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left === right ? 0 : left < right ? -1 : 1))
        .map(([key, child]) => [key, stableJsonValue(child)]),
    );
  }
  return value;
}

function canonicalJson(value) {
  return JSON.stringify(stableJsonValue(value));
}

/** Read the source-owned schema contract without a second hard-coded version. */
export function readManagedWorkflowSchemaReleaseContract(rootDir) {
  const sourcePath = path.join(
    rootDir,
    'packages',
    'studio-server-api',
    'src',
    'routes',
    'workflows',
    'managed',
    'schema-migrations.ts',
  );
  const source = fs.readFileSync(sourcePath, 'utf8');
  const currentMatch = source.match(/export const CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION = (\d+);/);
  const minimumMatch = source.match(
    /export const MINIMUM_ROLLBACK_COMPATIBLE_MANAGED_WORKFLOW_SCHEMA_VERSION = (\d+);/,
  );
  if (!currentMatch || !minimumMatch) {
    throw new Error(
      `[studio-server-release-manifest] Could not read the managed workflow schema release contract from ${sourcePath}`,
    );
  }
  const version = Number(currentMatch[1]);
  const minimumRollbackCompatibleVersion = Number(minimumMatch[1]);
  positiveInteger(version, 'managed workflow schema version');
  positiveInteger(minimumRollbackCompatibleVersion, 'managed workflow schema minimum rollback-compatible version');
  if (minimumRollbackCompatibleVersion > version) {
    throw new Error(
      '[studio-server-release-manifest] Managed workflow schema minimum rollback-compatible version cannot exceed the current version',
    );
  }
  return { version, minimumRollbackCompatibleVersion };
}

function listChartFiles(chartDirectory, relativeDirectory = '') {
  return fs
    .readdirSync(path.join(chartDirectory, relativeDirectory), { withFileTypes: true })
    .sort((left, right) => (left.name === right.name ? 0 : left.name < right.name ? -1 : 1))
    .flatMap((entry) => {
      const relativePath = path.join(relativeDirectory, entry.name);
      if (entry.isDirectory()) return listChartFiles(chartDirectory, relativePath);
      if (entry.isFile()) return [relativePath];
      throw new Error(`[studio-server-release-manifest] Helm chart contains unsupported entry ${relativePath}`);
    });
}

function getChartContentDigest(chartDirectory) {
  const hash = createHash('sha256');
  for (const relativePath of listChartFiles(chartDirectory)) {
    const canonicalPath = relativePath.split(path.sep).join('/');
    const contents = fs.readFileSync(path.join(chartDirectory, relativePath), 'utf8').replace(/\r\n/g, '\n');
    hash.update(canonicalPath);
    hash.update('\0');
    hash.update(contents);
    hash.update('\0');
  }
  return `sha256:${hash.digest('hex')}`;
}

export function readHelmChartIdentity(rootDir) {
  const chartDirectory = path.join(rootDir, 'deploy', 'studio-server', 'helm');
  const chartPath = path.join(chartDirectory, 'Chart.yaml');
  const chart = fs.readFileSync(chartPath, 'utf8');
  const name = chart.match(/^name:\s*(\S+)\s*$/m)?.[1];
  const version = chart.match(/^version:\s*["']?([^\s"']+)["']?\s*$/m)?.[1];
  return {
    name: requiredString(name, 'Helm chart name'),
    version: requiredString(version, 'Helm chart version'),
    contentDigest: getChartContentDigest(chartDirectory),
  };
}

export function assertStudioServerReleaseManifest(manifest, { requirePromoted = false } = {}) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('[studio-server-release-manifest] manifest must be an object');
  }
  if (
    manifest.formatVersion !== STUDIO_SERVER_RELEASE_MANIFEST_VERSION &&
    manifest.formatVersion !== STUDIO_SERVER_LEGACY_RELEASE_MANIFEST_VERSION
  ) {
    throw new Error(
      `[studio-server-release-manifest] formatVersion must be ${STUDIO_SERVER_LEGACY_RELEASE_MANIFEST_VERSION} or ${STUDIO_SERVER_RELEASE_MANIFEST_VERSION}`,
    );
  }
  if (!['candidate', 'promoted'].includes(manifest.state)) {
    throw new Error('[studio-server-release-manifest] state must be candidate or promoted');
  }
  if (requirePromoted && manifest.state !== 'promoted') {
    throw new Error(
      '[studio-server-release-manifest] Production deployment requires a promoted release manifest, not a candidate manifest',
    );
  }

  const source = manifest.source ?? {};
  const sha = requiredString(source.sha, 'source.sha').toLowerCase();
  if (!sourceShaPattern.test(sha)) {
    throw new Error('[studio-server-release-manifest] source.sha must be a 40-character lowercase Git commit');
  }
  const chart = manifest.chart ?? {};
  const database = manifest.database?.managedWorkflowSchema ?? {};
  const schemaVersion = positiveInteger(database.version, 'database.managedWorkflowSchema.version');
  const minimumRollbackCompatibleVersion = positiveInteger(
    database.minimumRollbackCompatibleVersion,
    'database.managedWorkflowSchema.minimumRollbackCompatibleVersion',
  );
  if (minimumRollbackCompatibleVersion > schemaVersion) {
    throw new Error(
      '[studio-server-release-manifest] database.managedWorkflowSchema.minimumRollbackCompatibleVersion cannot exceed version',
    );
  }

  const evidence = manifest.evidence ?? {};
  const normalized = {
    formatVersion: manifest.formatVersion,
    state: manifest.state,
    createdAt: assertTimestamp(manifest.createdAt, 'createdAt'),
    source: {
      repository: requiredString(source.repository, 'source.repository'),
      ref: requiredString(source.ref, 'source.ref'),
      sha,
    },
    chart: {
      name: requiredString(chart.name, 'chart.name'),
      version: requiredString(chart.version, 'chart.version'),
      contentDigest: sha256Digest(chart.contentDigest, 'chart.contentDigest'),
    },
    database: {
      managedWorkflowSchema: {
        version: schemaVersion,
        minimumRollbackCompatibleVersion,
      },
    },
    images: assertImages(manifest.images),
    ...(manifest.formatVersion === STUDIO_SERVER_RELEASE_MANIFEST_VERSION
      ? { lineage: assertLineage(manifest.lineage) }
      : {}),
    evidence: {
      candidate: assertEvidence(evidence.candidate, 'evidence.candidate'),
      ...(manifest.state === 'promoted'
        ? {
            promotion: {
              ...assertEvidence(evidence.promotion, 'evidence.promotion'),
              promotedAt: assertTimestamp(evidence.promotion?.promotedAt, 'evidence.promotion.promotedAt'),
            },
          }
        : {}),
    },
  };
  if (manifest.recordingStorage !== undefined)
    normalized.recordingStorage = recordingStorageContract(manifest.recordingStorage);
  if (evidence.ha) normalized.evidence.ha = assertHaReleaseEvidence(evidence.ha, normalized);
  if (evidence.integration)
    normalized.evidence.integration = assertIntegrationReleaseEvidence(evidence.integration, normalized);
  if (evidence.runtimeControl)
    normalized.evidence.runtimeControl = assertRuntimeControlEvidence(evidence.runtimeControl, normalized);
  if (evidence.runtimeAutoscaling)
    normalized.evidence.runtimeAutoscaling = assertRuntimeAutoscalingEvidence(evidence.runtimeAutoscaling, normalized);
  if (manifest.imageOrigins !== undefined)
    normalized.imageOrigins = assertImageOrigins(manifest.imageOrigins, normalized);
  const control = normalized.evidence.runtimeControl,
    scaling = normalized.evidence.runtimeAutoscaling;
  if (
    control?.qualification ||
    scaling?.qualification ||
    [4, 5].includes(control?.protocol) ||
    [3, 4].includes(scaling?.protocol)
  ) {
    const focusedScaling = control?.protocol === 5 ? 4 : control?.protocol === 4 ? 3 : undefined;
    if (
      JSON.stringify(control?.qualification) !== JSON.stringify(scaling?.qualification) ||
      !control?.qualification ||
      (focusedScaling !== undefined ? scaling?.protocol !== focusedScaling : [3, 4].includes(scaling?.protocol)) ||
      (control?.protocol === 5 &&
        (control.requestSamples !== scaling?.requestSamples ||
          control.autoscalerPolicyDigest !== scaling?.policyDigest))
    )
      throw Error('Runtime and autoscaling qualification tiers must describe the same operation');
  }
  return normalized;
}

/**
 * Hash the normalized semantic manifest rather than its source bytes. This
 * keeps lineage stable across harmless JSON indentation and object-key order
 * while still changing for every release-relevant field.
 */
export function getStudioServerReleaseManifestDigest(manifest, { requirePromoted = false } = {}) {
  const release = assertStudioServerReleaseManifest(manifest, { requirePromoted });
  return `sha256:${createHash('sha256').update(canonicalJson(release)).digest('hex')}`;
}

function predecessorReferenceFor(manifest) {
  const predecessor = assertStudioServerReleaseManifest(manifest, { requirePromoted: true });
  return {
    manifestDigest: getStudioServerReleaseManifestDigest(predecessor, { requirePromoted: true }),
    sourceSha: predecessor.source.sha,
    managedWorkflowSchemaVersion: predecessor.database.managedWorkflowSchema.version,
    images: predecessor.images,
  };
}

function assertPredecessorReferenceMatchesRelease(reference, release, description) {
  const expected = predecessorReferenceFor(release);
  if (canonicalJson(reference) !== canonicalJson(expected)) {
    throw new Error(
      `[studio-server-release-manifest] ${description} does not match the candidate's exact predecessor manifest. Refuse stale, sibling, ancestor, or modified rollback evidence.`,
    );
  }
  return release;
}

/**
 * Re-read the production lineage head immediately before promotion. A
 * candidate tested against one predecessor must never be promoted after a
 * different release has become production.
 */
export function assertStudioServerReleasePredecessor(candidateManifest, currentProductionManifest = null) {
  return assertReleasePredecessor(candidateManifest, currentProductionManifest, 'publication');
}

/** Compatibility fixtures and deployment compare the actual installed release,
 * independently of the publication head checked again before promotion. */
export function assertStudioServerReleaseInstalledPredecessor(candidateManifest, installedManifest = null) {
  return assertReleasePredecessor(candidateManifest, installedManifest, 'installed');
}

function assertReleasePredecessor(candidateManifest, currentManifest, scope) {
  const candidate = assertStudioServerReleaseManifest(candidateManifest);
  if (candidate.state !== 'candidate') {
    throw new Error('[studio-server-release-manifest] Predecessor validation requires a candidate release manifest');
  }
  if (candidate.formatVersion !== STUDIO_SERVER_RELEASE_MANIFEST_VERSION) {
    throw new Error('[studio-server-release-manifest] Legacy candidates cannot be promoted without lineage evidence');
  }
  const predecessor = candidate.lineage.predecessor;
  if (predecessor === null) {
    if (currentManifest !== null) {
      throw new Error(
        scope === 'publication'
          ? '[studio-server-release-manifest] Candidate was created as a bootstrap release, but a production predecessor now exists. Rebuild and retest the candidate against the current production release.'
          : '[studio-server-release-manifest] Candidate was created as a bootstrap release, but an installed predecessor exists. Select and qualify that exact installed release.',
      );
    }
    return candidate;
  }
  if (currentManifest === null) {
    throw new Error(
      scope === 'publication'
        ? '[studio-server-release-manifest] Candidate requires a production predecessor, but the production release-manifest pointer is missing. Restore the immutable predecessor evidence before promotion.'
        : '[studio-server-release-manifest] Candidate requires an installed predecessor, but its immutable manifest is missing.',
    );
  }
  // Publication and installation advance independently. An explicitly selected
  // installed predecessor does not waive the publication-head freshness fence.
  assertPredecessorReferenceMatchesRelease(
    scope === 'publication' ? candidate.lineage.publicationHead ?? predecessor : predecessor,
    currentManifest,
    scope === 'publication' ? 'Current publication head' : 'Installed predecessor',
  );
  return candidate;
}

export function assertReleaseManifestMatchesCurrentChart(manifest, rootDir, { requirePromoted = true } = {}) {
  const release = assertStudioServerReleaseManifest(manifest, { requirePromoted });
  const currentChart = readHelmChartIdentity(rootDir);
  if (
    release.chart.name !== currentChart.name ||
    release.chart.version !== currentChart.version ||
    release.chart.contentDigest !== currentChart.contentDigest
  ) {
    throw new Error(
      `[studio-server-release-manifest] The current Helm chart (${currentChart.name} ${currentChart.version} ${currentChart.contentDigest}) does not match release manifest chart (${release.chart.name} ${release.chart.version} ${release.chart.contentDigest}). Check out the matching release source before deploying.`,
    );
  }
  return release;
}

/**
 * A release artifact is meaningful only alongside the exact source revision
 * that created its chart, migration contract, and deployment tool. The caller
 * resolves the checkout identity because this module deliberately has no Git
 * process dependency.
 */
export function assertReleaseManifestMatchesCurrentSource(manifest, currentSourceSha, { requirePromoted = true } = {}) {
  const release = assertStudioServerReleaseManifest(manifest, { requirePromoted });
  const checkoutSha = requiredString(currentSourceSha, 'current source SHA').toLowerCase();
  if (!sourceShaPattern.test(checkoutSha)) {
    throw new Error('[studio-server-release-manifest] current source SHA must be a 40-character Git commit');
  }
  const deploymentSource = releaseToolingSource(release);
  if (deploymentSource !== checkoutSha) {
    throw new Error(
      `[studio-server-release-manifest] The current checkout (${checkoutSha}) does not match release manifest source (${deploymentSource}). Check out the manifest deployment source before deploying.`,
    );
  }
  return release;
}

export function createStudioServerReleaseManifest({
  rootDir,
  source,
  images,
  imageOrigins,
  candidateEvidence,
  haEvidence,
  predecessorRelease = null,
  publicationHeadRelease,
  createdAt = new Date().toISOString(),
}) {
  const schema = readManagedWorkflowSchemaReleaseContract(rootDir);
  const recordingStorage = readRecordingStorageReleaseContract(rootDir);
  const chart = readHelmChartIdentity(rootDir);
  return assertStudioServerReleaseManifest({
    formatVersion: STUDIO_SERVER_RELEASE_MANIFEST_VERSION,
    state: 'candidate',
    createdAt,
    source,
    chart,
    database: { managedWorkflowSchema: schema },
    ...(recordingStorage ? { recordingStorage } : {}),
    images,
    ...(imageOrigins ? { imageOrigins } : {}),
    lineage: {
      predecessor: predecessorRelease === null ? null : predecessorReferenceFor(predecessorRelease),
      ...(publicationHeadRelease !== undefined
        ? { publicationHead: predecessorReferenceFor(publicationHeadRelease) }
        : {}),
    },
    evidence: { candidate: candidateEvidence, ...(haEvidence ? { ha: haEvidence } : {}) },
  });
}

export function promoteStudioServerReleaseManifest(
  manifest,
  { promotionEvidence, promotedAt = new Date().toISOString() } = {},
) {
  const candidate = assertStudioServerReleaseManifest(manifest);
  if (candidate.state !== 'candidate') {
    throw new Error('[studio-server-release-manifest] Only a candidate release manifest can be promoted');
  }
  if (candidate.formatVersion !== STUDIO_SERVER_RELEASE_MANIFEST_VERSION) {
    throw new Error('[studio-server-release-manifest] Legacy candidates cannot be promoted without lineage evidence');
  }
  return assertStudioServerReleaseManifest(
    {
      ...candidate,
      state: 'promoted',
      evidence: {
        ...candidate.evidence,
        promotion: { ...promotionEvidence, promotedAt },
      },
    },
    { requirePromoted: true },
  );
}

function releaseValuesFor({ manifest, chart, images, compatibility, migrationJobEnabled, legacyStartupSettingsFiles }) {
  return {
    images: Object.fromEntries(
      Object.entries(images).map(([component, image]) => [
        component,
        {
          repository: image.repository,
          digest: image.digest,
        },
      ]),
    ),
    workflowSchema: {
      compatibility,
      migrationJob: { enabled: migrationJobEnabled },
    },
    compatibility: { legacyStartupSettingsFiles },
    release: {
      production: {
        enabled: true,
        manifestDigest: getStudioServerReleaseManifestDigest(manifest, { requirePromoted: true }),
        sourceSha: manifest.source.sha,
        ...(manifest.recordingStorage ? { recordingStorage: manifest.recordingStorage } : {}),
        ...(manifest.evidence.ha?.protocol === 3
          ? { browserContract: manifest.evidence.ha.browserContract }
          : manifest.evidence.runtimeControl?.browserCompatibility
            ? { browserContract: manifest.evidence.runtimeControl.browserCompatibility.browserContract }
            : {}),
        verification: {
          workflow: manifest.evidence.promotion.workflow,
          runId: manifest.evidence.promotion.runId,
          runAttempt: manifest.evidence.promotion.runAttempt,
        },
        chart,
        database: {
          managedWorkflowSchemaVersion: compatibility.maximumVersion,
        },
      },
    },
  };
}

export function createProductionHelmValues(manifest) {
  const release = assertStudioServerReleaseManifest(manifest, { requirePromoted: true });
  const schema = release.database.managedWorkflowSchema;
  return releaseValuesFor({
    manifest: release,
    chart: release.chart,
    images: release.images,
    // A normal release must verify exactly the candidate schema. The declared
    // rollback floor is consumed only by createForwardRollbackHelmValues(),
    // where the previous image verifies the already-migrated schema.
    compatibility: {
      minimumVersion: schema.version,
      maximumVersion: schema.version,
    },
    migrationJobEnabled: true,
    legacyStartupSettingsFiles: false,
  });
}

/**
 * Helm history cannot reverse a database migration. This constructs a forward
 * rollback: it restores the previous image set, disables the migration Job,
 * and preserves the candidate schema as the serving verifier's upper bound.
 */
export function createForwardRollbackHelmValues({ failedRelease, rollbackRelease }) {
  const failed = assertStudioServerReleaseManifest(failedRelease, { requirePromoted: true });
  const rollback = assertStudioServerReleaseManifest(rollbackRelease, { requirePromoted: true });
  if (failed.formatVersion !== STUDIO_SERVER_RELEASE_MANIFEST_VERSION) {
    throw new Error(
      '[studio-server-release-manifest] Forward rollback requires a lineage-aware release manifest. Legacy releases are explicitly non-rollbackable through this command; use the tested restore or repair-forward procedure.',
    );
  }
  if (failed.lineage.predecessor === null) {
    throw new Error(
      '[studio-server-release-manifest] Bootstrap releases have no verified predecessor and cannot use automated forward rollback.',
    );
  }
  assertPredecessorReferenceMatchesRelease(failed.lineage.predecessor, rollback, 'Requested forward-rollback release');
  assertRecordingStorageUpgrade(failed.recordingStorage, rollback.recordingStorage);
  const activeSchema = failed.database.managedWorkflowSchema;
  const rollbackSchema = rollback.database.managedWorkflowSchema;
  if (activeSchema.version < rollbackSchema.version) {
    throw new Error(
      '[studio-server-release-manifest] Cannot roll forward to a release whose schema is newer than the active schema',
    );
  }
  if (activeSchema.minimumRollbackCompatibleVersion > rollbackSchema.version) {
    throw new Error(
      `[studio-server-release-manifest] Release schema ${activeSchema.version} is not declared compatible with rollback release schema ${rollbackSchema.version}; do not use Helm rollback. Repair forward with a compatible image instead.`,
    );
  }
  return releaseValuesFor({
    manifest: rollback,
    // A forward rollback runs the current chart with the previous image set.
    // Keep its rendered-chart identity rather than incorrectly claiming that
    // the older image manifest's chart rendered these resources.
    chart: failed.chart,
    images: rollback.images,
    compatibility: {
      // The rollback floor names compatible predecessor images; it is not the
      // schema required by this image's own queries. Only widen upward to the
      // already-migrated successor, never below the rollback image's version.
      minimumVersion: rollbackSchema.version,
      maximumVersion: activeSchema.version,
    },
    migrationJobEnabled: false,
    legacyStartupSettingsFiles: true,
  });
}
