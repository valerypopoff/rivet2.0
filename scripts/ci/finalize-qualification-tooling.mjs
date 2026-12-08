import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCiRetainedValidation } from '../../deploy/studio-server/scripts/lib/ci-retained-validation.mjs';
import { CI_TOOLING_VALIDATION_CONTRACT } from '../../deploy/studio-server/scripts/lib/ci-actor-recovery-validation.mjs';
import {
  assertCiIntegrationValidation,
  integrationBinding,
} from '../../deploy/studio-server/scripts/lib/ci-integration-validation.mjs';

export function joinIntegrationTooling(integration, publication, candidate) {
  return assertCiIntegrationValidation(
    {
      protocol: 1,
      outcome: 'passed',
      scope: 'component-integration',
      binding: integrationBinding(publication, candidate),
      integration,
      publication,
    },
    publication,
    candidate,
  );
}

export function joinQualificationTooling(compact, actorRecovery, publication, candidate) {
  assert.equal(
    publication.validationContract,
    CI_TOOLING_VALIDATION_CONTRACT,
    'New producers cannot downgrade recovery validation',
  );
  return assertCiRetainedValidation({ ...compact, actorRecovery }, publication, candidate);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2);
  assert.ok(files.length === 4 || files.length === 5);
  const output = files.pop();
  const [publication, candidate, first, second] = await Promise.all(
    files.map(async (f) => JSON.parse(await fs.readFile(f, 'utf8'))),
  );
  const result = second
    ? joinQualificationTooling(first, second, publication, candidate)
    : joinIntegrationTooling(first, publication, candidate);
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}
