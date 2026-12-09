import type { FixtureReadinessOptions } from '../../../../packages/studio-server-api/src/tests/helpers/storage-readiness-contract.js';

export function waitForFixtureStorage(options: FixtureReadinessOptions): Promise<void>;
