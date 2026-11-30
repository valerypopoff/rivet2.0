// Shim for @tauri-apps/api/fs
// All operations route through /api/native/* endpoints

import { RIVET_API_BASE_URL } from '../../studio-server-shared/hosted-env';

const API = RIVET_API_BASE_URL;

export enum BaseDirectory {
  Audio = 1,
  Cache,
  Config,
  Data,
  LocalData,
  Document,
  Download,
  Picture,
  Public,
  Video,
  Resource,
  Temp,
  AppConfig,
  AppData,
  AppLocalData,
  AppCache,
  AppLog,
  Desktop,
  Executable,
  Font,
  Home,
  Runtime,
  Template,
}

export interface FsOptions {
  baseDir?: BaseDirectory;
  recursive?: boolean;
}

export interface FileEntry {
  path: string;
  name?: string;
  children?: FileEntry[];
}

function normalizeRelativeEntryPath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function joinEntryPath(basePath: string, relativePath: string): string {
  const normalizedBasePath = basePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const normalizedRelativePath = normalizeRelativeEntryPath(relativePath);

  if (!normalizedRelativePath) {
    return normalizedBasePath;
  }

  if (!normalizedBasePath) {
    return normalizedRelativePath;
  }

  return `${normalizedBasePath}/${normalizedRelativePath}`;
}

function buildFileEntries(basePath: string, relativeEntries: string[]): FileEntry[] {
  const normalizedEntries = Array.from(
    new Set(relativeEntries.map((entry) => normalizeRelativeEntryPath(entry)).filter(Boolean)),
  );
  const hasDescendants = new Set<string>();

  for (const entry of normalizedEntries) {
    const segments = entry.split('/');
    let currentPath = '';
    for (let index = 0; index < segments.length - 1; index += 1) {
      currentPath = currentPath ? `${currentPath}/${segments[index]}` : segments[index]!;
      hasDescendants.add(currentPath);
    }
  }

  const rootEntries: FileEntry[] = [];
  const entriesByRelativePath = new Map<string, FileEntry>();

  for (const entry of normalizedEntries.sort((left, right) => left.localeCompare(right))) {
    const segments = entry.split('/');
    let currentPath = '';
    let siblingEntries = rootEntries;

    for (let index = 0; index < segments.length; index += 1) {
      currentPath = currentPath ? `${currentPath}/${segments[index]}` : segments[index]!;

      let currentEntry = entriesByRelativePath.get(currentPath);
      if (!currentEntry) {
        currentEntry = {
          path: joinEntryPath(basePath, currentPath),
          name: segments[index],
        };
        siblingEntries.push(currentEntry);
        entriesByRelativePath.set(currentPath, currentEntry);
      }

      if (index < segments.length - 1 || hasDescendants.has(currentPath)) {
        currentEntry.children ??= [];
        siblingEntries = currentEntry.children;
      }
    }
  }

  return rootEntries;
}

function baseDirName(dir?: BaseDirectory): string | undefined {
  if (dir === undefined) return undefined;
  const map: Record<number, string> = {
    [BaseDirectory.AppCache]: 'appCache',
    [BaseDirectory.AppConfig]: 'appConfig',
    [BaseDirectory.AppData]: 'appData',
    [BaseDirectory.AppLocalData]: 'appLocalData',
    [BaseDirectory.AppLog]: 'appLog',
    [BaseDirectory.Audio]: 'audio',
    [BaseDirectory.Cache]: 'cache',
    [BaseDirectory.Config]: 'config',
    [BaseDirectory.Data]: 'data',
    [BaseDirectory.Desktop]: 'desktop',
    [BaseDirectory.Document]: 'document',
    [BaseDirectory.Download]: 'download',
    [BaseDirectory.Executable]: 'executable',
    [BaseDirectory.Font]: 'font',
    [BaseDirectory.Home]: 'home',
    [BaseDirectory.LocalData]: 'localData',
    [BaseDirectory.Picture]: 'picture',
    [BaseDirectory.Public]: 'public',
    [BaseDirectory.Resource]: 'resource',
    [BaseDirectory.Runtime]: 'runtime',
    [BaseDirectory.Temp]: 'temp',
    [BaseDirectory.Template]: 'template',
    [BaseDirectory.Video]: 'video',
  };
  return map[dir];
}

async function readLegacyDir(path: string, options?: FsOptions): Promise<FileEntry[]> {
  const resp = await fetch(`${API}/native/readdir`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path,
      baseDir: baseDirName(options?.baseDir),
      options: {
        recursive: options?.recursive ?? false,
        includeDirectories: true,
        relative: true,
      },
    }),
  });
  if (!resp.ok) throw new Error(`readDir failed: ${resp.statusText}`);
  const entries = (await resp.json()) as string[];
  return buildFileEntries(path, entries);
}

export async function readTextFile(path: string, options?: FsOptions): Promise<string> {
  const resp = await fetch(`${API}/native/read-text`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, baseDir: baseDirName(options?.baseDir) }),
  });
  if (!resp.ok) throw new Error(`readTextFile failed: ${resp.statusText}`);
  const data = await resp.json();
  return data.contents;
}

export async function readFile(path: string, options?: FsOptions): Promise<Uint8Array> {
  const resp = await fetch(`${API}/native/read-binary`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, baseDir: baseDirName(options?.baseDir) }),
  });
  if (!resp.ok) throw new Error(`readBinaryFile failed: ${resp.statusText}`);
  const data = await resp.json();
  const binary = atob(data.contents);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function writeText(
  path: string | { path: string; contents: string },
  contents?: string | Uint8Array,
  options?: FsOptions,
): Promise<void> {
  let filePath: string;
  let fileContents: string;
  let baseDir: string | undefined;

  if (typeof path === 'object') {
    filePath = path.path;
    fileContents = path.contents;
    baseDir = baseDirName(options?.baseDir);
  } else {
    filePath = path;
    fileContents = contents as string;
    baseDir = baseDirName(options?.baseDir);
  }

  const resp = await fetch(`${API}/native/write-text`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: filePath, contents: fileContents, baseDir }),
  });
  if (!resp.ok) throw new Error(`writeFile failed: ${resp.statusText}`);
}

export async function writeFile(
  path: string | { path: string; contents: Uint8Array },
  contents?: Uint8Array,
  options?: FsOptions,
): Promise<void> {
  let filePath: string;
  let fileContents: Uint8Array;
  let baseDir: string | undefined;

  if (typeof path === 'object') {
    filePath = path.path;
    fileContents = path.contents;
    baseDir = baseDirName(options?.baseDir);
  } else {
    filePath = path;
    fileContents = contents as Uint8Array;
    baseDir = baseDirName(options?.baseDir);
  }

  // Convert Uint8Array to base64
  let binary = '';
  for (let i = 0; i < fileContents.length; i++) {
    binary += String.fromCharCode(fileContents[i]!);
  }
  const b64 = btoa(binary);

  const resp = await fetch(`${API}/native/write-binary`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: filePath, contents: b64, baseDir }),
  });
  if (!resp.ok) throw new Error(`writeBinaryFile failed: ${resp.statusText}`);
}

export async function writeTextFile(
  path: string | { path: string; contents: string },
  contents?: string,
  options?: FsOptions,
): Promise<void> {
  return writeText(path, contents, options);
}

export async function exists(path: string, options?: FsOptions): Promise<boolean> {
  const resp = await fetch(`${API}/native/exists`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, baseDir: baseDirName(options?.baseDir) }),
  });
  if (!resp.ok) throw new Error(`exists failed: ${resp.statusText}`);
  const data = await resp.json();
  return data.exists;
}

export async function mkdir(path: string, options?: FsOptions): Promise<void> {
  const resp = await fetch(`${API}/native/mkdir`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, recursive: options?.recursive ?? false }),
  });
  if (!resp.ok) throw new Error(`createDir failed: ${resp.statusText}`);
}

export async function remove(path: string, options?: FsOptions): Promise<void> {
  const resp = await fetch(`${API}/native/remove-dir`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, recursive: options?.recursive ?? false }),
  });
  if (!resp.ok) throw new Error(`removeDir failed: ${resp.statusText}`);
}

export async function removeFile(path: string, options?: FsOptions): Promise<void> {
  const resp = await fetch(`${API}/native/remove-file`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, baseDir: baseDirName(options?.baseDir) }),
  });
  if (!resp.ok) throw new Error(`removeFile failed: ${resp.statusText}`);
}

export async function readDir(path: string, options?: FsOptions) {
  const entries = await readLegacyDir(path, { ...options, recursive: false });
  return entries.map((entry) => ({
    name: entry.name ?? entry.path.split(/[\\/]/).pop()!,
    isDirectory: entry.children !== undefined,
    isFile: entry.children === undefined,
    isSymlink: false,
  }));
}
