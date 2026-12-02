import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pinPackageManagerTar } from './pin-package-manager-tar.mjs';
import { preparePackageManagerTarConsumers } from './package-manager-tar-consumers.mjs';

// test-style: fixture-read: verifies only generated package-manager fixtures.
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-npm-tar-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const npm = path.join(root, 'npm');
  const old = path.join(npm, 'node_modules/tar');
  const replacement = path.join(root, 'replacement');
  await fs.mkdir(old, { recursive: true });
  await fs.mkdir(replacement);
  const write = (directory, value) => fs.writeFile(path.join(directory, 'package.json'), JSON.stringify(value));
  const npmManifest = { name: 'npm', version: '11.21.1', dependencies: { tar: '^7.5.22', other: '1.0.0' } };
  const dependencies = { minipass: '^7.1.2' };
  await write(npm, npmManifest);
  await write(old, { name: 'tar', version: '7.5.22', dependencies });
  await write(replacement, { name: 'tar', version: '8.0.4' });
  await fs.writeFile(path.join(old, 'marker'), 'old');
  await fs.writeFile(path.join(replacement, 'marker'), 'fixed');
  return { root, npm, old, replacement, write, npmManifest, dependencies };
}

test('npm uses the reviewed compatible tar without losing its other dependencies', async (t) => {
  const f = await fixture(t);
  await pinPackageManagerTar(f.npm, f.replacement, 'npm');
  assert.equal(await fs.readFile(path.join(f.old, 'marker'), 'utf8'), 'fixed');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.npm, 'package.json'), 'utf8')), {
    ...f.npmManifest,
    dependencies: { ...f.npmManifest.dependencies, tar: '8.0.4' },
  });
  assert.equal(await fs.readFile(path.join(f.replacement, 'marker'), 'utf8'), 'fixed');
});

test('changed npm or tar identity and dependency resolution reject before replacing anything', async (t) => {
  for (const mode of ['npm', 'installed', 'replacement', 'dependencies']) {
    await t.test(mode, async (t) => {
      const f = await fixture(t);
      if (mode === 'npm') await f.write(f.npm, { ...f.npmManifest, version: '11.22.0' });
      if (mode === 'installed') await f.write(f.old, { name: 'tar', version: '7.5.23', dependencies: f.dependencies });
      if (mode === 'replacement') await f.write(f.replacement, { name: 'tar', version: '7.5.21' });
      if (mode === 'dependencies')
        await f.write(f.replacement, { name: 'tar', version: '8.0.4', dependencies: { minipass: '^8.0.0' } });
      const before = await fs.readFile(path.join(f.npm, 'package.json'), 'utf8');
      await assert.rejects(pinPackageManagerTar(f.npm, f.replacement, 'npm'));
      assert.equal(await fs.readFile(path.join(f.old, 'marker'), 'utf8'), 'old');
      assert.equal(await fs.readFile(path.join(f.replacement, 'marker'), 'utf8'), 'fixed');
      assert.equal(await fs.readFile(path.join(f.npm, 'package.json'), 'utf8'), before);
    });
  }
});

test('a redirected installed package cannot replace files outside the package manager', async (t) => {
  const f = await fixture(t);
  const outside = path.join(f.root, 'outside');
  await fs.rename(f.old, outside);
  await fs.symlink(outside, f.old, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(pinPackageManagerTar(f.npm, f.replacement, 'npm'), /real directory|escaped its package manager/);
  assert.equal(await fs.readFile(path.join(outside, 'marker'), 'utf8'), 'old');
  assert.equal(await fs.readFile(path.join(f.replacement, 'marker'), 'utf8'), 'fixed');
});

test('pnpm uses the same verified pin in its dist tree without inventing root dependencies', async (t) => {
  const f = await fixture(t);
  await fs.mkdir(path.join(f.npm, 'dist'));
  await fs.rename(path.join(f.npm, 'node_modules'), path.join(f.npm, 'dist/node_modules'));
  const manifest = { name: 'pnpm', version: '10.34.8' };
  await f.write(f.npm, manifest);
  await pinPackageManagerTar(f.npm, f.replacement, 'pnpm');
  assert.equal(await fs.readFile(path.join(f.npm, 'dist/node_modules/tar/marker'), 'utf8'), 'fixed');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.npm, 'package.json'), 'utf8')), manifest);
  assert.equal(await fs.readFile(path.join(f.replacement, 'marker'), 'utf8'), 'fixed');
});

test('unknown or redirected tar callers fail before changing package-manager files', async (t) => {
  for (const redirected of [false, true]) {
    await t.test(redirected ? 'redirected caller' : 'changed caller', async (t) => {
      const f = await fixture(t);
      await f.write(f.npm, { name: 'pnpm', version: '10.34.8' });
      const consumer = path.join(f.npm, 'dist/node_modules/node-gyp/lib/install.js');
      await fs.mkdir(path.dirname(consumer), { recursive: true });
      const outside = path.join(f.root, 'outside');
      await fs.mkdir(outside);
      await fs.writeFile(path.join(outside, 'install.js'), 'unreviewed caller');
      if (redirected) {
        await fs.rm(path.dirname(consumer), { recursive: true });
        await fs.symlink(outside, path.dirname(consumer), process.platform === 'win32' ? 'junction' : 'dir');
      } else await fs.writeFile(consumer, 'unreviewed caller');
      const before = await fs.readFile(path.join(f.npm, 'package.json'), 'utf8');
      await assert.rejects(
        preparePackageManagerTarConsumers(f.npm, 'pnpm'),
        redirected ? /escaped its package manager/ : /Review changed tar consumer/,
      );
      assert.equal(await fs.readFile(consumer, 'utf8'), 'unreviewed caller');
      assert.equal(await fs.readFile(path.join(f.npm, 'package.json'), 'utf8'), before);
    });
  }
});
