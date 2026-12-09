import type {
  ReadinessPeer,
  ReadinessPeerOptions,
} from '../../../../packages/studio-server-api/src/tests/helpers/storage-readiness-contract.js';

export function startReadinessPeer(options?: ReadinessPeerOptions): Promise<ReadinessPeer>;
