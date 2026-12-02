import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pinNpmTar } from './pin-npm-tar.mjs';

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
  await write(replacement, { name: 'tar', version: '7.5.21', dependencies });
  await fs.writeFile(path.join(old, 'marker'), 'old');
  await fs.writeFile(path.join(replacement, 'marker'), 'fixed');
  return { root, npm, old, replacement, write, npmManifest, dependencies };
}

test('npm uses the reviewed compatible tar without losing its other dependencies', async (t) => {
  const f = await fixture(t);
  await pinNpmTar(f.npm, f.replacement);
  assert.equal(await fs.readFile(path.join(f.old, 'marker'), 'utf8'), 'fixed');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.npm, 'package.json'), 'utf8')), {
    ...f.npmManifest,
    dependencies: { ...f.npmManifest.dependencies, tar: '7.5.21' },
  });
  await assert.rejects(fs.stat(f.replacement), { code: 'ENOENT' });
});

test('changed npm or tar identity and dependency resolution reject before replacing anything', async (t) => {
  for (const mode of ['npm', 'installed', 'replacement', 'dependencies']) {
    await t.test(mode, async (t) => {
      const f = await fixture(t);
      if (mode === 'npm') await f.write(f.npm, { ...f.npmManifest, version: '11.22.0' });
      if (mode === 'installed') await f.write(f.old, { name: 'tar', version: '7.5.23', dependencies: f.dependencies });
      if (mode === 'replacement')
        await f.write(f.replacement, { name: 'tar', version: '8.0.4', dependencies: f.dependencies });
      if (mode === 'dependencies')
        await f.write(f.replacement, { name: 'tar', version: '7.5.21', dependencies: { minipass: '^8.0.0' } });
      const before = await fs.readFile(path.join(f.npm, 'package.json'), 'utf8');
      await assert.rejects(pinNpmTar(f.npm, f.replacement));
      assert.equal(await fs.readFile(path.join(f.old, 'marker'), 'utf8'), 'old');
      assert.equal(await fs.readFile(path.join(f.replacement, 'marker'), 'utf8'), 'fixed');
      assert.equal(await fs.readFile(path.join(f.npm, 'package.json'), 'utf8'), before);
    });
  }
});

test('a redirected installed package cannot replace files outside npm', async (t) => {
  const f = await fixture(t);
  const outside = path.join(f.root, 'outside');
  await fs.rename(f.old, outside);
  await fs.symlink(outside, f.old, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(pinNpmTar(f.npm, f.replacement), /real directory|escaped npm/);
  assert.equal(await fs.readFile(path.join(outside, 'marker'), 'utf8'), 'old');
  assert.equal(await fs.readFile(path.join(f.replacement, 'marker'), 'utf8'), 'fixed');
});
