import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCiRetainedValidation } from '../../deploy/studio-server/scripts/lib/ci-retained-validation.mjs';
import { CI_TOOLING_VALIDATION_CONTRACT } from '../../deploy/studio-server/scripts/lib/ci-actor-recovery-validation.mjs';

export function joinQualificationTooling(compact, actorRecovery, publication, candidate) {
  assert.equal(
    publication.validationContract,
    CI_TOOLING_VALIDATION_CONTRACT,
    'New producers cannot downgrade recovery validation',
  );
  return assertCiRetainedValidation({ ...compact, actorRecovery }, publication, candidate);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [publicationFile, candidateFile, compactFile, recoveryFile, output] = process.argv.slice(2);
  assert.ok(output && process.argv.length === 7);
  const values = await Promise.all(
    [compactFile, recoveryFile, publicationFile, candidateFile].map(async (f) =>
      JSON.parse(await fs.readFile(f, 'utf8')),
    ),
  );
  const result = joinQualificationTooling(...values);
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}
