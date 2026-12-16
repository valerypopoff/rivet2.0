export declare const MANAGED_POSTGRES_CONNECTION_TIMEOUT_MS: number;
export declare const POSTGRES_QUERY_TIMEOUTS: Readonly<{ statement_timeout: number; query_timeout: number }>;
export declare function normalizePostgresConnectionString(connectionString: string): string;
export declare function postgresConnectionConfig(connectionString: string, sslMode: string): {
  connectionString: string;
  ssl: false | { rejectUnauthorized: boolean };
  keepAlive: boolean;
  keepAliveInitialDelayMillis: number;
  idleTimeoutMillis: number;
  connectionTimeoutMillis: number;
} & typeof POSTGRES_QUERY_TIMEOUTS;
export declare function reportIdlePostgresError(error: unknown): void;
