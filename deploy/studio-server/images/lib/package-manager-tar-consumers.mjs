import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

const hash = (text) => createHash('sha256').update(text).digest('hex');
function replaceOnce(source, before, after) {
  const index = source.indexOf(before);
  assert.ok(index >= 0 && source.indexOf(before, index + before.length) < 0, 'Review changed tar consumer');
  return source.slice(0, index) + after + source.slice(index + before.length);
}
const nodeGyp = (source) =>
  replaceOnce(
    source,
    '              tar.extract({\n                strip: 1,',
    '              async input => tar.extract({\n                input,\n                strip: 1,',
  );
// These are the complete tar callers in the pinned npm and pnpm distributions.
// Adapt their Node-stream calls to tar 8's public web-stream/async API. Tar's
// parser, containment checks, archive options and integrity owners stay intact.
const consumers = [
  [
    'npm',
    'node_modules/pacote/lib/dir.js',
    '185f5bc3ec548b1a6adfe963e4ed2275159e3654b6ca0d136a45671bf642c0df',
    '3e877044a98d00d69dc4c75419eebb312b6ee20cd207e5fdb905d178af748be4',
    (s) =>
      replaceOnce(
        s,
        'tar.c(tarCreateOptions(this.package), files)',
        "require('node:stream').Readable.fromWeb(tar.c(tarCreateOptions(this.package), files))",
      ),
  ],
  [
    'npm',
    'lib/utils/tar.js',
    '6d53ea7bf72553d9b96ab41eb2cbe7f2012ad786798f9f850dde9a1618e74fff',
    'dc36b67e4285a627ffe238ae4ed92c46f62b89862b37701abb7b46cdbd3c769c',
    (s) =>
      replaceOnce(
        replaceOnce(s, 'const stream = tar.t({', 'await tar.t({\n    input: tarball,'),
        '  stream.end(tarball)\n',
        '',
      ),
  ],
  [
    'npm',
    'node_modules/libnpmdiff/lib/tarball.js',
    'ff15dbdd5bacdeff5500c6ef220808958e59a04af45e39d584c21743a53b9ea0',
    'b62f7328785cebec178f3e7f88ad12f74da2e16ed85ec59880f01f492e7c2a1f',
    (s) =>
      replaceOnce(
        s,
        '.then(files =>\n      tar.c(tarCreateOptions(manifest), files).concat()\n    )',
        '.then(async files =>\n      Buffer.from(await new Response(tar.c(tarCreateOptions(manifest), files)).arrayBuffer())\n    )',
      ),
  ],
  [
    'npm',
    'node_modules/libnpmdiff/lib/untar.js',
    '945beeab5e36f3f0097570fb52767e51b1dd0fb5b214c32ac3028f71ea37a9f2',
    'e1a325694c831218b498c5eb423dabc535e083e581bd0739132df904e3ba728a',
    (s) => {
      s = replaceOnce(
        s,
        'const untar = ({ files, refs }, { filterFiles, item, prefix }) => {',
        'const untar = async ({ files, refs }, { filterFiles, item, prefix }) => {',
      );
      s = replaceOnce(
        s,
        '  tar.list({\n    filter: (path, entry) => {',
        '  await tar.list({\n    input: item,\n    onEntry: async (entry) => {\n      const path = entry.path',
      );
      s = replaceOnce(s, 'content = entry.concat()', 'content = await entry.bytes()');
      s = replaceOnce(
        s,
        "  })\n    .on('error', /* istanbul ignore next */ e => {\n      throw e\n    })\n    .end(item)",
        '  })',
      );
      s = replaceOnce(s, '    untar({', '    await untar({');
      return replaceOnce(
        s,
        "allRefs[index].content = content.toString('utf8')",
        "allRefs[index].content = Buffer.from(content).toString('utf8')",
      );
    },
  ],
  [
    'npm',
    'lib/commands/stage/download.js',
    '2db24308b3221cb1a0260c654961727c648c4490d8910c0c10c1f4c24e0546c5',
    '1b5a4b525216e3a731c9d9b44ccaabe736fd65abddf1895f724199793bee0a9f',
    (s) => {
      s = replaceOnce(
        s,
        'const stream = tar.t({\n      onentry (entry) {',
        'await tar.t({\n      input: tarballData,\n      async onEntry (entry) {',
      );
      s = replaceOnce(
        s,
        "          const chunks = []\n          entry.on('data', c => chunks.push(c))\n          entry.on('end', () => {\n            manifestJson = JSON.parse(Buffer.concat(chunks).toString())\n          })\n        } else {\n          entry.resume()",
        '          manifestJson = JSON.parse(await entry.text())',
      );
      return replaceOnce(
        s,
        '    // node-tar uses Minipass which processes synchronously on .end()\n    stream.end(tarballData)\n',
        '',
      );
    },
  ],
  [
    'npm',
    'node_modules/node-gyp/lib/install.js',
    'f0a0017fec48692a8eb8922b6eaff8d12f4a4eb1af4e42f23efa3e8797dff2c3',
    '5088912079dc07ac47ee0b12caa716aa5909f2d10fcb1c317bf134ca6b0bea5e',
    nodeGyp,
  ],
  [
    'pnpm',
    'dist/node_modules/node-gyp/lib/install.js',
    'f1dd462e1ad2618c758de94301181132a15a10686f5cad324d01bd36e6be0259',
    '08625aa795dcf4c7bfcbf6e647600da5bc95a63a9b172228cd93b4fea8289b57',
    nodeGyp,
  ],
  [
    'npm',
    'node_modules/pacote/lib/fetcher.js',
    '97dbf9a402ad3329c517aa35928da4c115a2e3a77b51f513729a8e253ee1144a',
    'c8a0d760b3c1b001c18dc5479ac8fd95dc5a1aeebfa7f6f52259f3b7c4063587',
    (s) => {
      const start = s.indexOf('  #extract (dest, tarball) {'),
        end = s.indexOf('\n  // always ensure', start);
      assert.ok(start >= 0 && end > start, 'Review changed pacote extraction');
      return (
        s.slice(0, start) +
        `  async #extract (dest, tarball) {
    try {
      await tar.x({ ...this.#tarxOptions({ cwd: dest }), input: tarball })
      return {
        resolved: this.resolved,
        integrity: this.integrity && String(this.integrity),
        from: this.from,
      }
    } catch (er) {
      log.warn('tar', er.message)
      log.silly('tar', er)
      throw er
    }
  }
` +
        s.slice(end)
      );
    },
  ],
];

export async function preparePackageManagerTarConsumers(directory, manager) {
  assert.ok(['npm', 'pnpm'].includes(manager), 'Unknown package manager');
  assert.ok((await fs.lstat(directory)).isDirectory(), 'Package root must be a real directory');
  const root = await fs.realpath(directory);
  const read = async (relative) => {
    const file = path.join(root, relative);
    assert.ok((await fs.lstat(file)).isFile(), 'Tar consumer must be a regular file');
    assert.equal(await fs.realpath(file), file, 'Tar consumer escaped its package manager');
    return { file, source: await fs.readFile(file, 'utf8') };
  };
  const identity = JSON.parse((await read('package.json')).source);
  assert.equal(identity.name, manager);
  assert.equal(identity.version, manager === 'npm' ? '11.21.1' : '10.34.8', 'Review changed package manager');
  const edits = [];
  for (const [owner, relative, before, after, convert] of consumers) {
    if (owner !== manager) continue;
    const { file, source } = await read(relative);
    assert.equal(hash(source), before, 'Review changed tar consumer: ' + relative);
    const changed = convert(source);
    assert.equal(hash(changed), after, 'Tar consumer adaptation differs: ' + relative);
    edits.push({ file, source: changed });
  }
  const modules = manager === 'npm' ? 'node_modules' : 'dist/node_modules';
  for (const name of manager === 'npm' ? ['node-gyp', 'pacote', 'libnpmdiff'] : ['node-gyp']) {
    const { file, source } = await read(path.join(modules, name, 'package.json'));
    const manifest = JSON.parse(source);
    assert.equal(manifest.name, name);
    assert.match(manifest.dependencies.tar, /^\^7\./, 'Review changed tar dependency');
    manifest.dependencies.tar = '8.0.4';
    edits.push({ file, source: JSON.stringify(manifest, null, 2) + '\n' });
  }
  return async () => {
    for (const { file, source } of edits) await fs.writeFile(file, source);
  };
}
