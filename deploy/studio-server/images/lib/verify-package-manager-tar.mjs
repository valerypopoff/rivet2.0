import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execute = promisify(execFile);

// Uses only generated local archives and a loopback header server. Runs in the
// actual image as its unprivileged runtime user, without contacting a registry.
export async function verifyPackageManagerTar(managers) {
  assert.ok(managers.length && managers.every((manager) => ['npm', 'pnpm'].includes(manager)));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-package-manager-smoke-'));
  const run = (file, args, cwd = directory) =>
    execute(file, args, {
      cwd,
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, HOME: directory, npm_config_cache: path.join(directory, 'cache') },
    });
  try {
    await assert.rejects(run('npm', ['init', '-y', '--offline']), /Classic npm init is disabled/);
    const fixture = path.join(directory, 'fixture');
    await fs.mkdir(fixture);
    const manifest = { name: 'rivet-security-fixture', version: '1.0.0', main: 'index.cjs', bin: 'bin.cjs' };
    await fs.writeFile(path.join(fixture, 'package.json'), JSON.stringify(manifest));
    await fs.writeFile(path.join(fixture, 'index.cjs'), 'module.exports = 42;');
    await fs.writeFile(path.join(fixture, 'bin.cjs'), '#!/usr/bin/env node\nconsole.log(42);');
    const packed = JSON.parse(
      (await run('npm', ['pack', fixture, '--json', '--offline', '--ignore-scripts'])).stdout,
    )[0];
    assert.deepEqual(packed.files.map((file) => file.path).sort(), ['bin.cjs', 'index.cjs', 'package.json']);
    const archive = path.join(directory, packed.filename);
    const npm = createRequire('/usr/local/lib/node_modules/npm/package.json');
    const tar = npm('tar');
    const makeArchive = async (entries) =>
      Buffer.from(await new Response(tar.create({ gzip: true }, entries)).arrayBuffer());
    const body = await fs.readFile(archive);
    const diff = await npm('libnpmdiff/lib/untar.js')(
      [
        { item: body, prefix: 'a/' },
        { item: body, prefix: 'b/' },
      ],
      { diffFiles: ['index.cjs'] },
    );
    assert.deepEqual([...diff.files], ['index.cjs']);
    assert.equal(diff.refs.get('a/index.cjs').content, 'module.exports = 42;');
    assert.equal(diff.refs.get('b/index.cjs').content, 'module.exports = 42;');
    const pacote = npm('pacote');
    await assert.rejects(
      pacote.extract(archive, path.join(directory, 'bad-integrity'), {
        cache: path.join(directory, 'bad-cache'),
        offline: true,
        integrity: 'sha512-' + Buffer.alloc(64).toString('base64'),
      }),
      (error) => error.code === 'EINTEGRITY',
    );
    const crafted = path.join(directory, 'crafted.tgz');
    await fs.writeFile(
      crafted,
      await makeArchive([
        new tar.WriteEntry({ path: 'package/package.json' }, JSON.stringify(manifest)),
        new tar.WriteEntry({ path: 'package/.gitignore' }, 'generated'),
        new tar.WriteEntry({ path: 'package/bin.cjs', mode: 0o600 }, '#!/usr/bin/env node\n'),
        new tar.WriteEntry({ path: 'package/link', type: 'SymbolicLink', linkpath: '/tmp/outside' }),
        new tar.WriteEntry({ path: 'package/../../escaped' }, 'must not escape'),
      ]),
    );
    const extracted = path.join(directory, 'extracted');
    await pacote.extract(crafted, extracted, { cache: path.join(directory, 'crafted-cache'), offline: true });
    assert.equal(await fs.readFile(path.join(extracted, '.npmignore'), 'utf8'), 'generated');
    assert.ok((await fs.stat(path.join(extracted, 'bin.cjs'))).mode & 0o111, 'Package binaries remain executable');
    await assert.rejects(fs.lstat(path.join(extracted, 'link')), { code: 'ENOENT' });
    await assert.rejects(fs.lstat(path.join(directory, 'escaped')), { code: 'ENOENT' });

    for (const manager of managers) {
      const modules = `/usr/local/lib/node_modules/${manager}/${manager === 'pnpm' ? 'dist/' : ''}node_modules`;
      const gyp = createRequire(path.join(modules, 'node-gyp/package.json'));
      assert.equal(gyp('tar/package.json').version, '8.0.4');
      assert.equal(typeof gyp('./lib/build.js'), 'function', 'Linux native builds load without Windows globs');
      if (manager === 'pnpm') {
        assert.equal(gyp('cross-spawn/package.json').version, '7.1.2');
        const spawned = gyp('cross-spawn').sync(process.execPath, ['-p', '42'], { encoding: 'utf8' });
        assert.equal(spawned.status, 0, spawned.stderr);
        assert.equal(spawned.stdout.trim(), '42');
      }
      for (const name of ['tinyglobby', 'picomatch'])
        assert.throws(() => gyp.resolve(name), { code: 'MODULE_NOT_FOUND' }, 'Omit the unused Windows parser');
      const project = path.join(directory, manager);
      await fs.mkdir(project);
      await fs.writeFile(path.join(project, 'package.json'), '{"private":true}');
      await run(
        manager,
        manager === 'npm'
          ? ['install', '--ignore-scripts', '--offline', '--no-audit', '--no-fund', '--package-lock=false', archive]
          : ['add', '--offline', '--ignore-scripts', '--store-dir', path.join(directory, 'store'), archive],
        project,
      );
      assert.equal(createRequire(path.join(project, 'package.json'))('rivet-security-fixture'), 42);
      assert.equal((await run(path.join(project, 'node_modules/.bin/rivet-security-fixture'), [])).stdout.trim(), '42');
      if (manager === 'npm') {
        const packedInstalled = await npm('libnpmdiff/lib/tarball.js')(
          { ...manifest, _resolved: path.join(project, 'node_modules/rivet-security-fixture') },
          { where: project },
        );
        const installedContents = await npm('./lib/utils/tar.js').getContents(manifest, packedInstalled);
        assert.ok(installedContents.files.some((file) => file.path === 'index.cjs'));
      }
      await verifyHeaders(
        gyp,
        path.join(directory, manager + '-headers'),
        makeArchive,
        tar,
        run,
        manager === 'npm' ? { body, name: manifest.name } : null,
      );
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function verifyHeaders(gyp, root, makeArchive, tar, run, stage) {
  await fs.mkdir(root);
  const filename = `node-v${process.versions.node}-headers.tar.gz`;
  const headerPath = `node-v${process.versions.node}/include/node/node.h`;
  const headers = await makeArchive([new tar.WriteEntry({ path: headerPath }, '/* fixture header */')]);
  let mode = 'valid';
  const stageId = '8ab8f835-4797-4cd7-bdcc-e8b385d00b70';
  const server = createServer((request, response) => {
    if (stage && request.url === `/-/stage/${stageId}/tarball`) {
      response.end(stage.body);
    } else if (request.url.endsWith('/' + filename)) {
      response.end(mode === 'truncated' ? headers.subarray(0, 20) : headers);
    } else if (request.url.endsWith('/SHASUMS256.txt')) {
      const checksum = mode === 'bad-checksum' ? '0'.repeat(64) : createHash('sha256').update(headers).digest('hex');
      response.end(`${checksum}  ${filename}\n`);
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const registry = `http://127.0.0.1:${server.address().port}`;
    if (stage) {
      await run('npm', ['stage', 'download', stageId, '--registry', registry, '--json'], root);
      assert.deepEqual(await fs.readFile(path.join(root, `${stage.name}-1.0.0-${stageId}.tgz`)), stage.body);
    }
    const cli = gyp.resolve('./bin/node-gyp.js');
    const args = ['install', process.versions.node, '--dist-url', registry, '--devdir', root];
    await run(process.execPath, [cli, ...args]);
    const installed = path.join(root, process.versions.node);
    assert.equal(await fs.readFile(path.join(installed, 'include/node/node.h'), 'utf8'), '/* fixture header */');
    await fs.rm(installed, { recursive: true });
    for (mode of ['bad-checksum', 'truncated']) {
      await assert.rejects(run(process.execPath, [cli, ...args]), (error) => {
        assert.match(
          error.stderr,
          mode === 'bad-checksum' ? /checksum.*not match remote/ : /extract|unexpected|EOF|end of file/i,
        );
        return true;
      });
      await assert.rejects(fs.lstat(installed), { code: 'ENOENT' }, 'Failed native-header installs roll back');
    }
    const local = path.join(root, 'headers.tgz');
    await fs.writeFile(local, headers);
    await run(process.execPath, [cli, 'install', process.versions.node, '--tarball', local, '--devdir', root]);
    assert.equal(await fs.readFile(path.join(installed, 'include/node/node.h'), 'utf8'), '/* fixture header */');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await verifyPackageManagerTar(process.argv.slice(2));
  console.log('Package manager archives, integrity, executable modes and native-header install/rollback passed.');
}
