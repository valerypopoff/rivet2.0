import { isInTauri, unsupported } from './core.js';

type FileTreeEntry = { name: string; path: string; children?: FileTreeEntry[] };

async function filesystemOptions(options?: Record<string, unknown>) {
  const { BaseDirectory } = await import('@tauri-apps/api/path');
  const { dir, ...rest } = options ?? {};
  if (dir == null) return rest;
  const name = dir === 'App' ? 'AppConfig' : dir === 'Log' ? 'AppLog' : dir;
  if (typeof name !== 'string' || !(name in BaseDirectory)) {
    throw new Error(`Unsupported filesystem base directory: ${String(dir)}`);
  }
  return { ...rest, baseDir: BaseDirectory[name as keyof typeof BaseDirectory] };
}

export async function nativeReadDir(path: string, options?: Record<string, unknown>) {
  if (!isInTauri()) {
    unsupported('Filesystem access');
  }

  const { readDir } = await import('@tauri-apps/plugin-fs');
  const paths = await import('@tauri-apps/api/path');
  const { recursive, ...readOptions } = await filesystemOptions(options);
  let root = path;
  if (readOptions.baseDir === paths.BaseDirectory.Resource) {
    root = await paths.resolveResource(path);
  } else if (typeof readOptions.baseDir === 'number') {
    const name = paths.BaseDirectory[readOptions.baseDir]!;
    const directory = paths[`${name[0]!.toLowerCase()}${name.slice(1)}Dir` as keyof typeof paths] as
      | (() => Promise<string>)
      | undefined;
    if (!directory) throw new Error(`Unsupported filesystem base directory: ${name}`);
    root = await paths.resolve(await directory(), path);
  } else {
    root = await paths.resolve(path);
  }
  const separator = paths.sep();
  const visit = async (directory: string): Promise<FileTreeEntry[]> => {
    const entries = await readDir(directory);
    const tree: FileTreeEntry[] = [];
    for (const entry of entries) {
      const entryPath = directory.replace(/[\\/]+$/, '') + separator + entry.name;
      // Match the old tree contract without following symlinks into cycles.
      const children = entry.isDirectory ? (recursive && !entry.isSymlink ? await visit(entryPath) : []) : undefined;
      tree.push({ name: entry.name, path: entryPath, ...(children ? { children } : {}) });
    }
    return tree;
  };
  return await visit(root);
}

export async function nativeReadTextFile(path: string, options?: Record<string, unknown>): Promise<string> {
  if (!isInTauri()) {
    unsupported('Filesystem access');
  }

  const { readTextFile } = await import('@tauri-apps/plugin-fs');
  return await readTextFile(path, await filesystemOptions(options));
}

export async function nativeReadBinaryFile(path: string, options?: Record<string, unknown>): Promise<Uint8Array> {
  if (!isInTauri()) {
    unsupported('Filesystem access');
  }

  const { readFile } = await import('@tauri-apps/plugin-fs');
  return await readFile(path, await filesystemOptions(options));
}

export async function nativeWriteFile(pathOrOptions: unknown, data?: string, options?: Record<string, unknown>) {
  if (!isInTauri()) {
    unsupported('Filesystem access');
  }

  if (typeof pathOrOptions === 'string') {
    await nativeWriteTextFile(pathOrOptions, data ?? '', options);
  } else {
    const file = pathOrOptions as { path: string; contents: string };
    await nativeWriteTextFile(file.path, file.contents, options);
  }
}

export async function nativeWriteTextFile(path: string, data: string, options?: Record<string, unknown>) {
  if (!isInTauri()) {
    unsupported('Filesystem access');
  }

  const { writeTextFile } = await import('@tauri-apps/plugin-fs');
  await writeTextFile(path, data, await filesystemOptions(options));
}

export async function nativeWriteBinaryFile(path: string, data: Uint8Array, options?: Record<string, unknown>) {
  if (!isInTauri()) {
    unsupported('Filesystem access');
  }

  const { writeFile } = await import('@tauri-apps/plugin-fs');
  await writeFile(path, data, await filesystemOptions(options));
}

export async function nativeCreateDir(path: string, options?: Record<string, unknown>) {
  if (!isInTauri()) {
    unsupported('Filesystem access');
  }

  const { mkdir } = await import('@tauri-apps/plugin-fs');
  await mkdir(path, await filesystemOptions(options));
}

export async function nativeRemoveDir(path: string, options?: Record<string, unknown>) {
  if (!isInTauri()) {
    unsupported('Filesystem access');
  }

  const { remove } = await import('@tauri-apps/plugin-fs');
  await remove(path, await filesystemOptions(options));
}

export async function nativeExists(path: string, options?: Record<string, unknown>): Promise<boolean> {
  if (!isInTauri()) {
    return false;
  }

  const { exists } = await import('@tauri-apps/plugin-fs');
  return await exists(path, await filesystemOptions(options));
}
