// Compiler inputs owned by the tests. No implementation file is read or edited.
export const shared = '../../deploy/studio-server/scripts/fixtures/storage-readiness.mjs';
export const actor = '../../deploy/studio-server/scripts/fixtures/actor-recovery-store-readiness.mjs';
export const peer = '../../deploy/studio-server/scripts/test-fixtures/readiness-peer.mjs';
const contract = 'src/tests/helpers/storage-readiness-contract.ts';
const consumer = 'src/tests/helpers/storage-readiness.types.ts';
const adapter = 'src/tests/helpers/managed-storage-readiness.ts';
const contractImport = '../../../../packages/studio-server-api/src/tests/helpers/storage-readiness-contract.js';

export function readinessTypeFixture(fault) {
  if (fault !== undefined && !['factory', 'signal', 'actor', 'peer', 'export', 'return', 'unchecked'].includes(fault)) {
    throw new RangeError(`Unknown readiness type fault: ${fault}`);
  }
  const expression = fault === 'factory' ? 'undefined' : '({ destroy() {} })';
  const signal = fault === 'signal' ? 'undefined' : 'options.signal';
  const sharedSource = `// @ts-check
/** @param {import('${contractImport}').Options} options @returns {Promise<void>} */
export async function ${fault === 'export' ? 'missingImplementation' : 'waitForFixtureStorage'}(options) {
  /** @type {import('${contractImport}').Options} */
  const config = { stream: () => ${expression}, signal: options.signal };
  /** @type {AbortSignal} */
  const cancellation = ${signal};
  void config; void cancellation;
}
`;
  const actorSource = `// @ts-check
/** @param {import('${contractImport}').Options} options @returns {Promise<${fault === 'return' ? 'any' : 'void'}>} */
export async function waitForActorRecoveryStores(options) {
  /** @type {number} */
  const timeout = ${fault === 'actor' ? "'later'" : '1000'};
  void options; void timeout;
}
/** @param {import('${contractImport}').Options} options @returns {Promise<void>} */
export async function prepareActorRecoveryStores(options) { void options; }
`;
  const peerSource = `// @ts-${fault === 'unchecked' ? 'nocheck' : 'check'}
/** @returns {Promise<import('${contractImport}').Peer>} */
export async function startReadinessPeer() {
  /** @type {string[]} */
  const queries = [];
  queries.push(${fault === 'peer' ? '1' : "'SELECT 1'"});
  return { queries, async close() {} };
}
`;
  const files = [
    contract,
    consumer,
    adapter,
    shared,
    shared.replace('.mjs', '.d.mts'),
    actor,
    peer,
    peer.replace('.mjs', '.d.mts'),
  ];
  const config = {
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
      strict: true,
      noEmit: true,
      allowJs: true,
      checkJs: false,
      skipLibCheck: true,
      types: [],
    },
    files,
    include: [],
  };
  const sources = new Map([
    [
      contract,
      `export type Options = { stream: () => { destroy(): void }; signal: AbortSignal };
export type Peer = { queries: string[]; close(): Promise<void> };`,
    ],
    [
      consumer,
      `import type { Options } from './storage-readiness-contract.js';
const options: Options = { stream: () => ({ destroy() {} }), signal: new AbortController().signal };
void options;`,
    ],
    [
      adapter,
      'export async function waitForManagedStorage(options: { signal: AbortSignal }): Promise<void> { void options; }',
    ],
    [shared, sharedSource],
    [actor, actorSource],
    [peer, peerSource],
    [
      shared.replace('.mjs', '.d.mts'),
      `import type { Options } from '${contractImport}';
export function waitForFixtureStorage(options: Options): Promise<void>;`,
    ],
    [
      peer.replace('.mjs', '.d.mts'),
      `import type { Peer } from '${contractImport}';
export function startReadinessPeer(): Promise<Peer>;`,
    ],
  ]);
  return {
    config,
    sources,
    inputs: () => {
      for (const file of config.files) if (!sources.has(file)) throw Error(`Missing owned compiler input: ${file}`);
      return new Map([...sources, ['tsconfig.readiness.json', JSON.stringify(config)]]);
    },
  };
}
