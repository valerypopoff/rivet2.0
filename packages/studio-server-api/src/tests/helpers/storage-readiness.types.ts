// Compile-only controls: included by API tsc and the narrow source type gate.
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import type { Client, ClientConfig } from 'pg';
import type { waitForManagedStorage } from './managed-storage-readiness.js';
import type { waitForFixtureStorage } from '../../../../../deploy/studio-server/scripts/fixtures/storage-readiness.mjs';
import type { startReadinessPeer } from '../../../../../deploy/studio-server/scripts/test-fixtures/readiness-peer.mjs';
import type {
  CreateReadinessClient,
  FixtureClientConfig,
  ManagedStorageReadinessOptions,
  ReadinessClient,
  ReadinessFetch,
} from './storage-readiness-contract.js';

type TypeControlDependencies = {
  Socket: typeof Socket;
  Client: typeof Client;
  managed: typeof waitForManagedStorage;
  fixture: typeof waitForFixtureStorage;
  peer: typeof startReadinessPeer;
  fetch: typeof fetch;
};

// Type-only imports leave the emitted helper inert, with no source-relative
// runtime imports to break when it is compiled under dist/.
export function storageReadinessTypeControls(
  generic: ClientConfig,
  duplex: Duplex,
  { Socket, Client, managed, fixture, peer: startPeer, fetch }: TypeControlDependencies,
) {
  const config: FixtureClientConfig = { stream: () => new Socket() };
  const realClient: ReadinessClient = new Client(config);
  const factory: CreateReadinessClient = (options) => new Client(options);
  const options: ManagedStorageReadinessOptions = {
    databaseUrl: 'postgres://fixture',
    objectStorageUrl: 'http://fixture',
    timeoutMs: 1000,
  };
  const defaultCompletion = managed(options);
  const fixtureCompletion = fixture({ ...options, createClient: factory });
  const completions: Promise<void>[] = [defaultCompletion, fixtureCompletion];
  const readinessFetch: ReadinessFetch = fetch;
  void readinessFetch('http://fixture', { signal: new AbortController().signal, redirect: 'error' });
  const double: CreateReadinessClient = () => ({
    connect: async () => realClient,
    query: async () => undefined,
    end: async () => {},
  });
  void managed({ ...options, createClient: double });

  // @ts-expect-error An arbitrary pg config does not promise an owned Socket factory.
  const missingFactory: FixtureClientConfig = generic;
  // @ts-expect-error A generic Duplex is insufficient for physical Socket cleanup.
  const broadFactory: FixtureClientConfig = { stream: () => duplex };
  // @ts-expect-error An absent factory result is not an owned transport.
  const absentSocket: FixtureClientConfig = { stream: () => undefined };
  // @ts-expect-error A readiness client must expose its cleanup operation.
  const missingEnd: ReadinessClient = { connect: async () => {}, query: async () => {} };
  // @ts-expect-error A readiness client must expose its read-only query operation.
  const missingQuery: ReadinessClient = { connect: async () => {}, end: async () => {} };
  // @ts-expect-error Invalid options must not disappear into the dynamic import's any.
  void managed({ ...options, timeoutMs: 'later' });
  // @ts-expect-error Shared readiness requires a factory; only the API adapter supplies a default.
  void fixture(options);
  // @ts-expect-error Every readiness GET must be cancellable.
  void readinessFetch('http://fixture', { redirect: 'error' });
  // @ts-expect-error Cancellation cannot be replaced by a null signal.
  void readinessFetch('http://fixture', { redirect: 'error', signal: null });
  // @ts-expect-error Readiness completion is void, not an unchecked dynamic result.
  void defaultCompletion.then((result) => result.ready);
  // @ts-expect-error The shared completion must have the same void contract.
  void fixtureCompletion.then((result) => result.ready);
  void startPeer({ holdClose: true }).then((peer) => {
    const queries: string[] = peer.queries;
    const closed: Promise<void> = peer.close();
    // @ts-expect-error Misspelled peer operations must be a compile error.
    peer.clsoe();
    // @ts-expect-error Recorded SQL is textual, not an untyped collection.
    peer.queries.push(1);
    return { queries, closed };
  });
  // @ts-expect-error Peer controls are boolean, not unchecked JavaScript options.
  void startPeer({ holdClose: 'yes' });
  return { config, realClient, completions, missingFactory, broadFactory, absentSocket, missingEnd, missingQuery };
}
