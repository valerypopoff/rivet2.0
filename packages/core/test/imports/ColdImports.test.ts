import test from 'node:test';
import { checkColdImport, coldImportTargets } from '../../scripts/check-cold-imports.mjs';

for (const target of coldImportTargets) {
  test(`cold source import: ${target.file}`, { timeout: 25_000 }, async (t) => {
    await checkColdImport('source', target, { signal: t.signal });
  });
}
