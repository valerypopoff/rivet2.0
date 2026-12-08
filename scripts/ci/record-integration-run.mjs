import fs from 'node:fs/promises';
import path from 'node:path';
import { assertIntegrationRun } from '../../deploy/studio-server/scripts/lib/ci-integration-validation.mjs';

const [writerFile, output] = process.argv.slice(2);
const env = process.env;
const value = assertIntegrationRun(
  {
    protocol: 1,
    contract: 'deterministic-integration-v1',
    sourceSha: env.GITHUB_SHA,
    runId: env.GITHUB_RUN_ID,
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT),
    jobs: JSON.parse(env.INTEGRATION_JOB_RESULTS),
    writerSettlement: JSON.parse(await fs.readFile(writerFile, 'utf8')),
  },
  { sourceSha: env.GITHUB_SHA, runId: env.GITHUB_RUN_ID, runAttempt: Number(env.GITHUB_RUN_ATTEMPT) },
);
await fs.mkdir(path.dirname(output), { recursive: true });
await fs.writeFile(output, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
