import {
  extractRuntimeLibraryArchive,
  publishEmptyRuntimeRelease,
  publishRuntimeLibraryCandidate,
  readRuntimeSnapshotLink,
  type RuntimeLibrarySnapshot,
} from '@valerypopoff/rivet-studio-server-bootstrap/runtime-release-cache';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { type LocalRuntimeLibraryState } from './workflow-catalog.js';

export async function materializeLocalRuntimeLibraries(
  root: string,
  state: LocalRuntimeLibraryState,
): Promise<RuntimeLibrarySnapshot> {
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const integrity = state.archive ? createHash('sha256').update(state.archive).digest('hex') : undefined;
  try {
    const current = readRuntimeSnapshotLink(root, state.manifest);
    if (!integrity || current.integrity === integrity) return current;
  } catch {
    // A missing/damaged disk cache is rebuilt from the catalog's archive.
    // Never fall back to an unverified cache or remove a previous reader's files.
  }
  const prepared = state.archive
    ? await (async () => {
        const extracted = await extractRuntimeLibraryArchive(root, state.archive!);
        try {
          return await publishRuntimeLibraryCandidate(root, extracted.candidate, state.manifest, {
            publishManifest: false,
            integrity,
          });
        } finally {
          await extracted.dispose();
        }
      })()
    : await publishEmptyRuntimeRelease(root, state.manifest, { publishManifest: false });
  const release = prepared.snapshot.directory;
  const releaseName = path.basename(release);
  const current = path.join(root, 'current');
  const previous = path.join(root, `previous-${randomUUID()}`);
  const nextLink = path.join(root, `link-${randomUUID()}`);
  let moved = false,
    promoted = false,
    replaceLink = false;
  try {
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) {
        const link = await fs.readlink(current);
        const target = path.resolve(root, link);
        if (
          !/^cache-[a-f0-9-]{36}$/.test(path.basename(target)) ||
          path.dirname(target) !== path.resolve(root) ||
          (process.platform !== 'win32' && path.isAbsolute(link))
        )
          throw new Error('Runtime-library cache has an unexpected activation link.');
        replaceLink = process.platform !== 'win32';
      } else if (!stat.isDirectory()) throw new Error('Runtime-library cache has an invalid activation entry.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await fs.symlink(releaseName, nextLink, process.platform === 'win32' ? 'junction' : 'dir');
    if (!replaceLink) {
      try {
        await fs.rename(current, previous);
        moved = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    try {
      await fs.rename(nextLink, current);
      promoted = true;
    } catch (error) {
      if (moved) await fs.rename(previous, current);
      throw error;
    }
    return prepared.snapshot;
  } finally {
    await fs.rm(nextLink, { force: true });
    if (promoted || !moved || (await fs.lstat(current).catch(() => null)))
      await fs.rm(previous, { recursive: true, force: true });
    if (!promoted) await fs.rm(release, { recursive: true, force: true });
  }
}
