import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { preparePackageManagerTarConsumers } from './package-manager-tar-consumers.mjs';

// Keep the reviewed package-manager versions, with their tar callers adapted to
// the patched tar 8 API. This affects only the Linux image copies.
const policies = {
  npm: { version: '11.21.1', modules: 'node_modules' },
  pnpm: { version: '10.34.8', modules: 'dist/node_modules' },
};
export async function pinPackageManagerTar(managerDirectory, replacementDirectory, manager) {
  assert.ok(Object.hasOwn(policies, manager), 'Unknown package manager');
  const policy = policies[manager];
  for (const directory of [managerDirectory, replacementDirectory])
    assert.ok((await fs.lstat(directory)).isDirectory(), 'Package roots must be real directories');
  const root = await fs.realpath(managerDirectory);
  const target = path.join(root, policy.modules, 'tar');
  assert.ok((await fs.lstat(target)).isDirectory(), 'Installed tar must be a real directory');
  assert.equal(await fs.realpath(target), target, 'Installed tar escaped its package manager');
  const read = async (directory) => {
    const file = path.join(directory, 'package.json');
    assert.ok((await fs.lstat(file)).isFile(), 'Package metadata must be a regular file');
    return JSON.parse(await fs.readFile(file, 'utf8'));
  };
  const installed = await read(root),
    old = await read(target),
    replacement = await read(replacementDirectory);
  assert.equal(installed.name, manager);
  assert.equal(installed.version, policy.version, 'Review changed package-manager contents');
  if (manager === 'npm') assert.equal(installed.dependencies.tar, '^7.5.22', 'Review changed npm tar requirement');
  assert.equal(old.name, 'tar');
  assert.equal(old.version, '7.5.22', 'Review changed bundled tar');
  assert.equal(replacement.name, 'tar');
  assert.equal(replacement.version, '8.0.4', 'Use the reviewed patched tar version');
  assert.deepEqual(replacement.dependencies ?? {}, {}, 'Review changed tar dependency resolution');
  // All checks precede either mutation. A failed image layer is never shipped.
  await fs.rm(target, { recursive: true });
  await fs.cp(replacementDirectory, target, { recursive: true, force: false, errorOnExist: true });
  if (manager === 'npm') {
    installed.dependencies.tar = '8.0.4';
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify(installed, null, 2) + '\n');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  assert.equal(process.platform, 'linux', 'This packaging pin is for Linux images only');
  const managers = process.argv.slice(2);
  assert.ok(managers.length && managers.every((manager) => Object.hasOwn(policies, manager)));
  assert.equal(new Set(managers).size, managers.length, 'Do not patch a manager twice');
  // Verify every exact upstream caller before changing any of them. A new
  // package-manager release requires review instead of silently skipping code.
  const adaptations = await Promise.all(
    managers.map((manager) => preparePackageManagerTarConsumers(`/usr/local/lib/node_modules/${manager}`, manager)),
  );
  for (const [index, manager] of managers.entries()) {
    await pinPackageManagerTar(
      `/usr/local/lib/node_modules/${manager}`,
      '/tmp/rivet-npm-security/node_modules/tar',
      manager,
    );
    await adaptations[index]();
  }
}
