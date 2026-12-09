import type { Socket } from 'node:net';
import type { ClientConfig } from 'pg';

// The disposable probe owns this exact transport, unlike arbitrary pg clients.
export type FixtureClientConfig = Omit<ClientConfig, 'stream'> & { stream: () => Socket };

export type ReadinessClient = {
  connect(): Promise<unknown>;
  query(text: string): Promise<unknown>;
  end(): Promise<void>;
  on?(event: 'error', listener: (error: Error) => void): unknown;
};

export type CreateReadinessClient = (config: FixtureClientConfig) => ReadinessClient;
export type ReadinessPgModule = Pick<typeof import('pg'), 'Client'>;
export type ReadinessFetch = (
  url: string,
  init: RequestInit & { signal: AbortSignal; redirect: 'error' },
) => Promise<Response>;

export type FixtureReadinessOptions = {
  databaseUrl: string;
  objectStorageUrl: string;
  timeoutMs: number;
  signal?: AbortSignal;
  now?: () => number;
  createClient: CreateReadinessClient;
  fetchImpl?: ReadinessFetch;
  allowDnsPropagation?: boolean;
};

export type ManagedStorageReadinessOptions = Omit<FixtureReadinessOptions, 'createClient' | 'allowDnsPropagation'> & {
  createClient?: CreateReadinessClient;
};

export type ActorStoreReadinessOptions = Pick<FixtureReadinessOptions, 'signal' | 'fetchImpl'> & {
  postgresUrl: string;
  minioUrl: string;
  timeoutMs?: number;
  createClient?: CreateReadinessClient;
};

export type ReadinessPeerOptions = { holdClose?: boolean; holdQuery?: boolean };
export type ReadinessPeer = {
  readonly databaseUrl: string;
  readonly queries: string[];
  readonly sockets: Set<Socket>;
  readonly connections: number;
  readonly terminations: number;
  disconnect(): void;
  close(): Promise<void>;
};
