import { lstatSync } from 'node:fs';
import path from 'node:path';
import type { RequestHandler, Response } from 'express';

import { getAppDataRoot } from './security.js';

const markerName = 'vm-migration-maintenance.json';
const passiveStreams = new Set<() => void>();
let passiveStreamsRetiring = false;

/** Notification-only SSE owners opt in after their asynchronous setup is
 * complete. Do not register executions or mutating requests here. */
export function watchVmMigrationPassiveStream(response: Response): boolean {
  if (passiveStreamsRetiring || isVmMigrationMaintenanceActive()) {
    response.end();
    return false;
  }
  const close = () => response.end();
  const release = () => {
    passiveStreams.delete(close);
    response.off('finish', release);
    response.off('close', release);
  };
  passiveStreams.add(close);
  response.once('finish', release);
  response.once('close', release);
  return true;
}

function closePassiveStreams(): void {
  for (const close of passiveStreams) close();
}

/** Terminal process admission only. It does not create a storage-maintenance
 * marker, cancel durable jobs, or fence another replica. Late observers close
 * too, including asynchronous subscriptions accepted before the fence. */
export function beginPassiveStreamRetirement(): void {
  passiveStreamsRetiring = true;
  closePassiveStreams();
}

function markerPath(): string {
  return path.join(getAppDataRoot(), markerName);
}

export function isVmMigrationMaintenanceActive(): boolean {
  try {
    const stat = lstatSync(markerPath());
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Invalid VM migration maintenance marker type.');
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** Installed before all data routes, including public GET execution routes. */
export const vmMigrationRequestBarrier: RequestHandler = (req, res, next) => {
  // Respect an existing pause marker left by an older installation. The current
  // server never creates or clears it.
  if (!isVmMigrationMaintenanceActive()) return next();
  const projectDownload =
    (/^\/api\/workflows\/project-bundles(?:\/[a-f0-9-]+(?:\/download)?)?$/.test(req.path) &&
      ['POST', 'GET', 'DELETE'].includes(req.method)) ||
    (req.method === 'POST' &&
      ['/api/workflows/projects/download', '/api/workflows/projects/published-versions/download'].includes(req.path)) ||
    (req.method === 'GET' && req.path === '/api/workflows/projects/published-versions');
  if (
    projectDownload ||
    (req.method === 'GET' && req.path === '/api/workflows/tree') ||
    // Infrastructure must restart while storage is frozen so operators can
    // reach recovery controls. These exact read-only routes still require auth.
    (req.method === 'GET' &&
      ['/internal/app-settings/proxy-config', '/internal/executor-runtime-config'].includes(req.path)) ||
    req.path.startsWith('/ui-auth') ||
    (req.method === 'GET' &&
      (req.path.startsWith('/api/app-settings/') ||
        req.path.startsWith('/api/config') ||
        req.path.startsWith('/api/deployment-status/')))
  ) {
    next();
    return;
  }
  res.setHeader('Retry-After', '60');
  res.status(503).json({ code: 'vm_migration_maintenance', error: 'Rivet Server is paused for storage migration.' });
};
