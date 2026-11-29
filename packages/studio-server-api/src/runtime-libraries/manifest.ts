import type { RuntimeCacheManifest } from '@valerypopoff/rivet-studio-server-bootstrap/runtime-release-cache';
import fs from 'node:fs';
import path from 'node:path';
import type { RuntimeLibraryEntry } from '../../../studio-server-shared/runtime-library-types.js';
export type { RuntimeLibraryEntry };
export interface RuntimeLibraryManifest {
  packages: Record<string, RuntimeLibraryEntry>;
  updatedAt: string;
  activeReleaseId?: string;
  runtimeCache?: RuntimeCacheManifest['runtimeCache'];
}

/** Rebuildable package cache only; PostgreSQL/S3 own every active release. */
export function getRootPath(): string {
  return process.env.RIVET_RUNTIME_LIBRARIES_ROOT ?? '/data/runtime-libraries';
}
export function ensureDirectories(): void {
  const root = getRootPath();
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(path.join(root, 'staging'), { recursive: true });
}
