import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

export const windowsScanner = Object.freeze({
  version: '0.76.1',
  platform: 'win32-x64',
  url: 'https://github.com/aquasecurity/trivy/releases/download/v0.76.1/trivy_0.76.1_windows-64bit.zip',
  archiveSha256: '1051f49cb22d5284f43425f72aad9cda63ca12ceb92e7caa06903490c82dc9bf',
  executableSha256: '94618922c9eb324d7099bf217b01504bfc1f87a0d46d6008cb24ec89b1d1a4bb',
});
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export async function verifyWindowsScanner(file) {
  assert.ok((await fs.lstat(file)).isFile(), 'Native scanner must be a regular file');
  assert.equal(sha256(await fs.readFile(file)), windowsScanner.executableSha256, 'Native scanner checksum differs');
  return { ...windowsScanner };
}

export function nativeScannerEnvironment(scratch, env = process.env) {
  // A host TRIVY_* setting must not change the policy used by the container.
  return {
    ...Object.fromEntries(Object.entries(env).filter(([key]) => !/^trivy_/i.test(key))),
    TEMP: scratch,
    TMP: scratch,
  };
}

export async function ensureWindowsScanner(root) {
  assert.equal(`${process.platform}-${process.arch}`, windowsScanner.platform, 'Unsupported native scanner platform');
  const directory = path.join(root, '.data/tools/trivy/0.76.1-windows-amd64');
  const executable = path.join(directory, 'trivy.exe');
  const exists = await fs.lstat(executable).then(
    () => true,
    (error) => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    },
  );
  if (!exists) {
    await fs.mkdir(directory, { recursive: true });
    const archive = path.join(directory, `download-${randomUUID()}.zip`);
    const extracted = path.join(directory, `extract-${randomUUID()}.exe`);
    try {
      const response = await fetch(windowsScanner.url, { signal: AbortSignal.timeout(90000) });
      assert.ok(response.ok, `Native scanner download failed: HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(sha256(bytes), windowsScanner.archiveSha256, 'Native scanner archive checksum differs');
      await fs.writeFile(archive, bytes, { flag: 'wx' });
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Add-Type -AssemblyName System.IO.Compression.FileSystem; $zip = [System.IO.Compression.ZipFile]::OpenRead($env:RIVET_SCAN_ARCHIVE); try { $entry = $zip.GetEntry("trivy.exe"); if (-not $entry) { throw "Scanner executable missing" }; [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $env:RIVET_SCAN_EXTRACTED, $false) } finally { $zip.Dispose() }',
        ],
        {
          env: { ...process.env, RIVET_SCAN_ARCHIVE: archive, RIVET_SCAN_EXTRACTED: extracted },
          timeout: 30000,
          windowsHide: true,
        },
      );
      await verifyWindowsScanner(extracted);
      await fs.rename(extracted, executable);
    } finally {
      await fs.rm(archive, { force: true });
      await fs.rm(extracted, { force: true });
    }
  }
  return { executable, evidence: await verifyWindowsScanner(executable) };
}
