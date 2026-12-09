import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('Core tests select the package compiler configuration', () => {
  assert.ok(process.env.TSX_TSCONFIG_PATH, 'The Core test command must select its tsconfig explicitly');
  assert.equal(
    path.resolve(process.env.TSX_TSCONFIG_PATH),
    fileURLToPath(new URL('../../tsconfig.json', import.meta.url)),
  );
});
