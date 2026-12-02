import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { verifyPackageManagerTar } from './verify-package-manager-tar.mjs';

// Run inside the final API/executor image, non-root, with only temporary scratch.
const require = createRequire('/app/package.json');
assert.equal(process.versions.node, '24.22.1');
const arguments_ = process.argv.slice(2);
if (arguments_.includes('--native-only'))
  assert.deepEqual(
    await fs.readdir('/app/node_modules/@esbuild'),
    [`linux-${process.arch}`],
    'Server images must retain their native esbuild package without shipping other platforms',
  );
const esbuild = require('esbuild');
assert.equal(esbuild.version, '0.25.12');
const cli = require.resolve('esbuild/bin/esbuild');
const executable = await fs.readFile(cli);
assert.equal(executable.subarray(0, 4).toString('hex'), '7f454c46', 'esbuild CLI must be a Linux executable');
assert.equal(
  executable.readUInt16LE(18),
  { x64: 62, arm64: 183 }[process.arch],
  'esbuild CLI architecture differs from Node',
);
assert.equal(execFileSync(cli, ['--version'], { encoding: 'utf8', timeout: 5000 }).trim(), esbuild.version);
const transformed = esbuild.transformSync('const value: number = 42; value', { loader: 'ts' });
assert.equal(Function(`${transformed.code}; return value`)(), 42);
const bundle = await esbuild.build({
  stdin: { contents: 'import value from "fixture:answer"; export default value;', resolveDir: '/tmp' },
  bundle: true,
  write: false,
  format: 'esm',
  plugins: [
    {
      name: 'fixture',
      setup(build) {
        build.onResolve({ filter: /^fixture:/ }, () => ({ path: 'answer', namespace: 'fixture' }));
        build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export default 42' }));
      },
    },
  ],
});
assert.equal(
  (await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`)).default,
  42,
);

const autoevals = createRequire(require.resolve('autoevals'));
const converter = createRequire(autoevals.resolve('zod-to-json-schema'));
const { z } = converter('zod/v3');
const schema = autoevals('zod-to-json-schema').zodToJsonSchema(z.object({ value: z.string() }));
assert.equal(schema.properties.value.type, 'string');

await verifyPackageManagerTar(arguments_.filter((argument) => argument !== '--native-only'));
console.log('Final-image esbuild, Zod, package archives, integrity and native-header checks passed.');
