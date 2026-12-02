import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// npm still requires tar's v7 stream API. 7.5.22 introduced the sync-stream
// completion regression; retain the unaffected v7 patch until npm supports v8.
export async function pinNpmTar(npmDirectory, replacementDirectory) {
  for (const directory of [npmDirectory, replacementDirectory])
    assert.ok((await fs.lstat(directory)).isDirectory(), 'Package roots must be real directories');
  const root = await fs.realpath(npmDirectory);
  const target = path.join(root, 'node_modules/tar');
  assert.ok((await fs.lstat(target)).isDirectory(), 'Installed tar must be a real directory');
  assert.equal(await fs.realpath(target), target, 'Installed tar escaped npm');
  const read = async (directory) => {
    const file = path.join(directory, 'package.json');
    assert.ok((await fs.lstat(file)).isFile(), 'Package metadata must be a regular file');
    return JSON.parse(await fs.readFile(file, 'utf8'));
  };
  const npm = await read(root),
    old = await read(target),
    replacement = await read(replacementDirectory);
  assert.equal(npm.name, 'npm');
  assert.equal(npm.version, '11.21.1', 'Review changed npm contents');
  assert.equal(npm.dependencies.tar, '^7.5.22', 'Review changed npm tar requirement');
  assert.equal(old.name, 'tar');
  assert.equal(old.version, '7.5.22', 'Review changed bundled tar');
  assert.equal(replacement.name, 'tar');
  assert.equal(replacement.version, '7.5.21', 'Use the reviewed unaffected tar version');
  assert.deepEqual(replacement.dependencies, old.dependencies, 'Review changed tar dependency resolution');
  // All checks precede either mutation. A failed image layer is never shipped.
  await fs.rm(target, { recursive: true });
  await fs.rename(replacementDirectory, target);
  npm.dependencies.tar = '7.5.21';
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify(npm, null, 2) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  assert.equal(process.platform, 'linux', 'This packaging pin is for Linux images only');
  await pinNpmTar('/usr/local/lib/node_modules/npm', '/tmp/rivet-npm-security/node_modules/tar');
}
