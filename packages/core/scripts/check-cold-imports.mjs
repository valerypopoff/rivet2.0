import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
export const coldImportTargets = Object.freeze([
  { file: 'model/nodes/ObjectNode', symbol: 'ObjectNodeImpl' },
  { file: 'model/nodes/ClassifierQuestionNode', symbol: 'ClassifierQuestionNodeImpl' },
  { file: 'model/nodes/ArrayNode', symbol: 'ArrayNodeImpl' },
  { file: 'model/nodes/BooleanNode', symbol: 'BooleanNodeImpl' },
  { file: 'index', symbol: 'GraphProcessor' },
]);

// A separate process for every entry is essential: importing the public API
// first would initialize the registry and conceal a dependency cycle.
export async function checkColdImport(mode, target, { signal } = {}) {
  assert.ok(mode === 'source' || mode === 'compiled');
  assert.ok(coldImportTargets.includes(target));
  const module = pathToFileURL(
    path.join(root, mode === 'source' ? 'src' : 'dist/esm', `${target.file}.${mode === 'source' ? 'ts' : 'js'}`),
  ).href;
  const code = `const m = await import(${JSON.stringify(module)}); if (typeof m[${JSON.stringify(target.symbol)}] !== 'function') throw Error('Missing expected cold-import export'); process.stdout.write('cold-import:passed\\n');`;
  try {
    const { stdout } = await run(
      process.execPath,
      [...(mode === 'source' ? ['--import', 'tsx'] : []), '--input-type=module', '--eval', code],
      {
        cwd: root,
        env: { ...process.env, TSX_TSCONFIG_PATH: path.join(root, 'tsconfig.json') },
        signal,
        timeout: 20_000,
        maxBuffer: 128 * 1024,
        windowsHide: true,
      },
    );
    assert.equal(stdout, 'cold-import:passed\n');
  } catch (error) {
    throw new Error(`Cold ${mode} import failed: ${target.file}\n${error.stderr ?? error.message}`, { cause: error });
  }
}
