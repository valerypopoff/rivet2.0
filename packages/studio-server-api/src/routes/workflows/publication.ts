import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { getAggregateWorkflowProjectStatus } from '../../../../studio-server-shared/workflow-types.js';
import { badRequest } from '../../utils/httpError.js';
import {
  getPublishedWorkflowSnapshotPath,
  getWorkflowDatasetPath,
  getWorkflowProjectSettingsPath,
  isSafePublishedSnapshotId,
  pathExists,
} from './fs-helpers.js';
import type {
  StoredWorkflowPublishedWebApp,
  StoredWorkflowProjectSettings,
  WorkflowProjectSettings,
  WorkflowProjectStatus,
} from './types.js';
import { normalizeEmailList, normalizePublicationVersion } from './publication-policy.js';
import { normalizeStoredEndpointName } from './endpoint-names.js';

/** Historical settings and hashes used by offline import and recording catalog reads. */
type WorkflowPublicationSourceSnapshot = {
  contents: string;
  datasetsContents: string | null;
};

async function appendWorkflowDatasetContentHash(
  hash: ReturnType<typeof createHash>,
  projectPath: string,
): Promise<void> {
  const datasetPath = getWorkflowDatasetPath(projectPath);

  if (await pathExists(datasetPath)) {
    const datasetContents = await fs.readFile(datasetPath, 'utf8');
    hash.update('\n--dataset--\n').update(datasetContents);
  } else {
    hash.update('\n--dataset-missing--\n');
  }
}

export async function getWorkflowProjectSettings(
  projectPath: string,
  projectName: string,
  options: {
    includeAggregatePublicationStatus?: boolean;
    root?: string;
    sourceSnapshot?: WorkflowPublicationSourceSnapshot & { settings: StoredWorkflowProjectSettings };
  } = {},
): Promise<WorkflowProjectSettings> {
  const storedSettings =
    options.sourceSnapshot?.settings ?? (await readStoredWorkflowProjectSettings(projectPath, projectName));
  const currentStateHash = storedSettings.publishedStateHash
    ? options.sourceSnapshot
      ? createWorkflowPublicationStateHashFromContents(
          options.sourceSnapshot.contents,
          options.sourceSnapshot.datasetsContents,
          storedSettings.endpointName,
        )
      : await createWorkflowPublicationStateHash(projectPath, storedSettings.endpointName)
    : '';
  const status = getDerivedWorkflowProjectStatus(storedSettings, currentStateHash);
  const includeAggregatePublicationStatus = options.includeAggregatePublicationStatus !== false;
  const webAppStatuses =
    includeAggregatePublicationStatus && options.root
      ? await getPublishedWebAppPublicationStatuses(options.root, projectPath, storedSettings.publishedWebApps)
      : [];

  return {
    status,
    ...(includeAggregatePublicationStatus
      ? { publicationStatus: getAggregateWorkflowProjectStatus(status, webAppStatuses) }
      : {}),
    endpointName: storedSettings.endpointName,
    publishedEndpointName: storedSettings.publishedEndpointName,
    endpointAccess: storedSettings.endpointAccess,
    lastPublishedAt: await resolveWorkflowLastPublishedAt(projectPath, storedSettings, status),
    publishedWebApps: storedSettings.publishedWebApps.map((webApp, index) => ({
      uiGraphId: webApp.uiGraphId,
      uiGraphName: webApp.uiGraphName,
      slug: webApp.slug,
      publishedAt: webApp.publishedAt,
      allowedEmails: webApp.allowedEmails,
      ...(webAppStatuses[index] ? { status: webAppStatuses[index] } : {}),
    })),
    publicationVersion: storedSettings.publicationVersion ?? '0',
  };
}

async function getPublishedWebAppPublicationStatuses(
  root: string,
  projectPath: string,
  publishedWebApps: readonly StoredWorkflowPublishedWebApp[],
): Promise<WorkflowProjectStatus[]> {
  if (publishedWebApps.length === 0) {
    return [];
  }

  let currentContentHashPromise: Promise<string> | null = null;
  const getCurrentContentHash = () => {
    currentContentHashPromise ??= createWorkflowProjectContentHash(projectPath);
    return currentContentHashPromise;
  };

  const publishedContentHashBySnapshotId = new Map<string, Promise<string>>();

  return Promise.all(
    publishedWebApps.map(async (webApp) => {
      let publishedContentHashPromise = publishedContentHashBySnapshotId.get(webApp.publishedSnapshotId);
      if (!publishedContentHashPromise) {
        publishedContentHashPromise = createWorkflowProjectContentHash(
          getPublishedWorkflowSnapshotPath(root, webApp.publishedSnapshotId),
        );
        publishedContentHashBySnapshotId.set(webApp.publishedSnapshotId, publishedContentHashPromise);
      }

      try {
        const [currentContentHash, publishedContentHash] = await Promise.all([
          getCurrentContentHash(),
          publishedContentHashPromise,
        ]);

        return currentContentHash === publishedContentHash ? 'published' : 'unpublished_changes';
      } catch (error: any) {
        if (error?.code === 'ENOENT') {
          return 'unpublished_changes';
        }

        throw error;
      }
    }),
  );
}

export async function readStoredWorkflowProjectSettings(
  projectPath: string,
  _projectName: string,
  checkedText?: string | null,
): Promise<StoredWorkflowProjectSettings> {
  if (checkedText === null) return createDefaultStoredWorkflowProjectSettings();
  const settingsPath = getWorkflowProjectSettingsPath(projectPath);
  let settingsText: string;
  try {
    settingsText = checkedText ?? (await fs.readFile(settingsPath, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return createDefaultStoredWorkflowProjectSettings();
    }
    throw error;
  }
  try {
    return normalizeStoredWorkflowProjectSettings(JSON.parse(settingsText) as unknown);
  } catch (error) {
    throw new Error(`Corrupt workflow publication settings for ${projectPath}; operator repair is required`, {
      cause: error,
    });
  }
}

export function createDefaultStoredWorkflowProjectSettings(): StoredWorkflowProjectSettings {
  return {
    publicationVersion: '0',
    endpointName: '',
    endpointAccess: 'public',
    publishedEndpointName: '',
    publishedSnapshotId: null,
    publishedStateHash: null,
    lastPublishedAt: null,
    publishedWebApps: [],
  };
}

export function normalizeStoredWorkflowProjectSettings(value: unknown): StoredWorkflowProjectSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid workflow publication settings object');
  }
  const defaults = createDefaultStoredWorkflowProjectSettings();
  const raw = value as Record<string, unknown>;
  for (const field of [
    'endpointName',
    'publishedEndpointName',
    'publishedSnapshotId',
    'publishedStateHash',
    'lastPublishedAt',
  ]) {
    if (raw[field] != null && typeof raw[field] !== 'string') {
      throw new Error(`Invalid workflow publication settings field ${field}`);
    }
  }
  if (raw.publishedWebApps != null && !Array.isArray(raw.publishedWebApps)) {
    throw new Error('Invalid workflow publication web apps');
  }
  const endpointName = normalizeStoredEndpointName(coerceString(raw.endpointName, defaults.endpointName));
  const publishedSnapshotId = coerceNullableString(raw.publishedSnapshotId, defaults.publishedSnapshotId);
  if (publishedSnapshotId != null && !isSafePublishedSnapshotId(publishedSnapshotId)) {
    throw new Error('Invalid published snapshot ID');
  }
  const publishedStateHash = coerceNullableString(raw.publishedStateHash, defaults.publishedStateHash);
  const lastPublishedAt = coerceNullableString(raw.lastPublishedAt, defaults.lastPublishedAt);
  const legacyStatus = typeof raw.status === 'string' ? raw.status : undefined;
  if (raw.endpointAccess != null && raw.endpointAccess !== 'public' && raw.endpointAccess !== 'internal') {
    throw badRequest('Invalid endpoint access');
  }

  if (
    legacyStatus != null &&
    legacyStatus !== 'unpublished' &&
    legacyStatus !== 'published' &&
    legacyStatus !== 'unpublished_changes'
  ) {
    throw badRequest('Invalid project status');
  }

  return {
    publicationVersion: raw.publicationVersion == null ? '0' : normalizePublicationVersion(raw.publicationVersion),
    endpointName,
    endpointAccess: raw.endpointAccess ?? 'public',
    publishedEndpointName: normalizeStoredEndpointName(
      coerceString(raw.publishedEndpointName, defaults.publishedEndpointName) ||
        (publishedStateHash ? endpointName : ''),
    ),
    publishedSnapshotId,
    publishedStateHash,
    lastPublishedAt,
    publishedWebApps: normalizeStoredWorkflowPublishedWebApps(raw.publishedWebApps),
    legacyStatus,
  };
}

function normalizeStoredWorkflowPublishedWebApps(value: unknown): StoredWorkflowPublishedWebApp[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const seenUiGraphIds = new Set<string>();
  const normalized: StoredWorkflowPublishedWebApp[] = [];

  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Invalid published web app entry');
    }
    const raw = item as Record<string, unknown>;
    if (
      (raw.appId != null && typeof raw.appId !== 'string') ||
      (raw.uiGraphName != null && typeof raw.uiGraphName !== 'string') ||
      (raw.allowedEmails != null &&
        typeof raw.allowedEmails !== 'string' &&
        (!Array.isArray(raw.allowedEmails) || !raw.allowedEmails.every((email) => typeof email === 'string')))
    ) {
      throw new Error('Invalid published web app access metadata');
    }
    const uiGraphId = coerceString(raw.uiGraphId, '').trim();
    const appId = coerceString(raw.appId, '').trim();
    const publishedSnapshotId = coerceString(raw.publishedSnapshotId, '').trim();
    const slug = normalizeStoredEndpointName(coerceString(raw.slug, ''));
    const publishedAt = coerceString(raw.publishedAt, '').trim();

    if (
      !uiGraphId ||
      !isSafePublishedSnapshotId(publishedSnapshotId) ||
      !slug ||
      !publishedAt ||
      seenUiGraphIds.has(uiGraphId)
    ) {
      throw new Error('Invalid or duplicate published web app entry');
    }

    seenUiGraphIds.add(uiGraphId);
    normalized.push({
      // Older filesystem settings did not retain a binding identifier. Use a
      // deterministic legacy value until this app's next publication/access
      // write, at which point the normal writer persists an opaque identifier.
      appId: appId || `legacy:${uiGraphId}`,
      uiGraphId,
      uiGraphName: coerceString(raw.uiGraphName, '').trim() || uiGraphId,
      slug,
      publishedSnapshotId,
      publishedAt,
      allowedEmails: normalizeEmailList(raw.allowedEmails),
    });
  }

  return normalized;
}

function getDerivedWorkflowProjectStatus(
  settings: StoredWorkflowProjectSettings,
  currentStateHash: string,
): WorkflowProjectStatus {
  if (settings.publishedStateHash) {
    return settings.publishedStateHash === currentStateHash ? 'published' : 'unpublished_changes';
  }

  if (settings.legacyStatus === 'published' || settings.legacyStatus === 'unpublished_changes') {
    return settings.legacyStatus;
  }

  return 'unpublished';
}

async function resolveWorkflowLastPublishedAt(
  projectPath: string,
  settings: StoredWorkflowProjectSettings,
  status: WorkflowProjectStatus,
): Promise<string | null> {
  if (settings.lastPublishedAt) {
    return settings.lastPublishedAt;
  }

  if (status === 'unpublished') {
    return null;
  }

  try {
    const settingsStats = await fs.stat(getWorkflowProjectSettingsPath(projectPath));
    return settingsStats.mtime.toISOString();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }

    throw error;
  }
}

async function createWorkflowPublicationStateHash(projectPath: string, endpointName: string): Promise<string> {
  const projectContents = await fs.readFile(projectPath, 'utf8');
  const hash = createHash('sha256').update(endpointName).update('\n').update(projectContents);

  await appendWorkflowDatasetContentHash(hash, projectPath);

  return hash.digest('hex');
}

export function createWorkflowPublicationStateHashFromContents(
  projectContents: string,
  datasetsContents: string | Buffer | null,
  endpointName: string,
): string {
  const hash = createHash('sha256').update(endpointName).update('\n').update(projectContents);
  if (datasetsContents == null) {
    hash.update('\n--dataset-missing--\n');
  } else {
    // Keep the existing UTF-8 state-hash contract while the snapshot itself
    // preserves the source sidecar bytes exactly.
    hash
      .update('\n--dataset--\n')
      .update(typeof datasetsContents === 'string' ? datasetsContents : datasetsContents.toString('utf8'));
  }
  return hash.digest('hex');
}

export async function createWorkflowProjectContentHash(projectPath: string): Promise<string> {
  const projectContents = await fs.readFile(projectPath, 'utf8');
  const hash = createHash('sha256').update(projectContents);

  await appendWorkflowDatasetContentHash(hash, projectPath);

  return hash.digest('hex');
}

export async function resolvePublishedWorkflowProjectPath(
  root: string,
  projectPath: string,
  settings: StoredWorkflowProjectSettings,
  sourceSnapshot?: WorkflowPublicationSourceSnapshot,
): Promise<string | null> {
  if (settings.publishedSnapshotId) {
    const publishedProjectPath = getPublishedWorkflowSnapshotPath(root, settings.publishedSnapshotId);
    if (await pathExists(publishedProjectPath)) {
      return publishedProjectPath;
    }
  }

  if (!settings.publishedEndpointName) {
    return null;
  }

  if (!settings.publishedStateHash) {
    if (settings.legacyStatus === 'published' || settings.legacyStatus === 'unpublished_changes') {
      return projectPath;
    }

    return null;
  }

  const currentStateHash = sourceSnapshot
    ? createWorkflowPublicationStateHashFromContents(
        sourceSnapshot.contents,
        sourceSnapshot.datasetsContents,
        settings.publishedEndpointName,
      )
    : await createWorkflowPublicationStateHash(projectPath, settings.publishedEndpointName);
  return currentStateHash === settings.publishedStateHash ? projectPath : null;
}

function coerceString(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function coerceNullableString(value: unknown, fallback: string | null): string | null {
  if (typeof value === 'string') {
    return value;
  }

  return value === null ? null : fallback;
}
