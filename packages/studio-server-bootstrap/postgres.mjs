// pg parses the URL after the explicit driver config. Keep Rivet's TLS policy
// and deadlines authoritative while preserving connection and routing options.
export function normalizePostgresConnectionString(connectionString) {
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    // The original URL error contains the input, including its credentials.
    throw new Error('Managed PostgreSQL connection string must be a valid URL.');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('Managed PostgreSQL connection string must use postgres or postgresql.');
  }
  for (const key of [...url.searchParams.keys()]) {
    const name = key.toLowerCase();
    if (['sslmode', 'connectiontimeoutmillis', 'statement_timeout', 'query_timeout'].includes(name)) {
      url.searchParams.delete(key);
    } else if (name.startsWith('ssl') || name === 'uselibpqcompat') {
      throw new Error('PostgreSQL URL TLS overrides are not supported. Configure Rivet database SSL mode instead.');
    }
  }
  return url.toString();
}

export const MANAGED_POSTGRES_CONNECTION_TIMEOUT_MS = 10_000;
export const POSTGRES_QUERY_TIMEOUTS = Object.freeze({ statement_timeout: 60_000, query_timeout: 65_000 });

export function postgresConnectionConfig(connectionString, sslMode) {
  if (!['disable', 'require', 'verify-full'].includes(sslMode)) {
    throw new Error('PostgreSQL SSL mode must be disable, require or verify-full.');
  }
  return {
    connectionString: normalizePostgresConnectionString(connectionString),
    ssl: sslMode === 'disable' ? false : { rejectUnauthorized: sslMode === 'verify-full' },
    keepAlive: true,
    keepAliveInitialDelayMillis: 30_000,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: MANAGED_POSTGRES_CONNECTION_TIMEOUT_MS,
    ...POSTGRES_QUERY_TIMEOUTS,
  };
}

// pg drops the failed idle client. Without a listener the pool's error event
// would terminate the API or executor, including unrelated accepted work.
export function reportIdlePostgresError(error) {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,32}$/.test(error.code) ? error.code : 'connection_lost';
  try {
    console.warn(`[managed-postgres] Idle connection lost (${code}). Future operations will reconnect.`);
  } catch {
    // Diagnostics must not interfere with the remaining clients.
  }
}
