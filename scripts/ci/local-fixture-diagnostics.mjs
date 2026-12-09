import assert from 'node:assert/strict';

const diagnosticLimitMs = 5000;
const cleanupReserveMs = 15000;
const diagnosticCodes = new Set([
  'DIAGNOSTIC_DEADLINE',
  'DIAGNOSTIC_COMMAND_EXIT',
  'DIAGNOSTIC_COMMAND_TIMEOUT',
  'ERR_ASSERTION',
]);
const processReasons = new Set([
  'settlement-timeout',
  'process-stat-unreadable',
  'process-stat-malformed',
  'process-list-unreadable',
  'process-table-limit',
  'signal-failed',
  'adapter-unreadable',
  'adapter-failed',
  'inspection-failed',
]);
const query = `SET statement_timeout='1000ms';
SELECT json_build_object(
  'writerDatabaseExists', EXISTS(SELECT 1 FROM pg_database WHERE datname='rivet_writer'),
  'waits', (SELECT COALESCE(json_agg(w), '[]'::json) FROM
    (SELECT state, wait_event_type, wait_event, count(*)::int AS count
     FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND backend_type='client backend'
     GROUP BY state, wait_event_type, wait_event) w));`;

export function throwFixtureErrors(primary, secondary, message) {
  const errors = [...(primary === undefined ? [] : [primary]), ...secondary];
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, message, primary === undefined ? {} : { cause: primary });
}

export function onceFixtureCleanup(cleanup) {
  let result;
  return () => (result ??= Promise.resolve().then(cleanup));
}

// Read only exact, labelled local fixtures. The caller owns command cancellation
// and the remaining cleanup budget; diagnostic failure never cancels cleanup.
export async function collectLocalFixtureDiagnostics({
  containers,
  ownerLabel,
  ownerId,
  run,
  remaining = () => 60000,
  now = () => performance.now(),
}) {
  assert.match(ownerLabel, /^[a-z][a-z0-9.-]{0,80}$/);
  assert.match(ownerId, /^[a-f0-9-]{36}$/);
  assert.ok(Array.isArray(containers) && containers.length <= 2);
  const end = now() + Math.max(0, Math.min(diagnosticLimitMs, remaining() - cleanupReserveMs));
  const report = { kind: 'local-fixture-failure', containers: [], errors: [], truncated: false };
  const recordError = (role, stage, error) => {
    // Do not serialize native command arguments/stderr: they may contain SQL.
    // Retain fixed operational reasons so command failure is not misreported as
    // an ownership mismatch merely because it happened during the inspect step.
    const reason =
      error?.code === 'RIVET_COMMAND_TREE_UNCONFIRMED' ||
      error?.message === 'Owned release process-tree shutdown is unconfirmed.'
        ? 'DIAGNOSTIC_PROCESS_TREE'
        : error?.message === 'Native command deadline exceeded before success acknowledgement.'
          ? 'DIAGNOSTIC_COMMAND_TIMEOUT'
          : error?.name === 'TimeoutError'
            ? 'DIAGNOSTIC_COMMAND_TIMEOUT'
            : 'DIAGNOSTIC_FAILED';
    const code = reason === 'DIAGNOSTIC_FAILED' && diagnosticCodes.has(error?.code) ? error.code : reason;
    const tree = error?.commandTree;
    const commandTree =
      tree?.confirmed === false && processReasons.has(tree.reason)
        ? {
            reason: tree.reason,
            ...(Number.isFinite(tree.allocatedMs) && tree.allocatedMs >= 0 ? { allocatedMs: tree.allocatedMs } : {}),
            ...(Number.isFinite(tree.elapsedMs) && tree.elapsedMs >= 0 ? { elapsedMs: tree.elapsedMs } : {}),
          }
        : undefined;
    report.errors.push({
      role,
      stage,
      name: ['Error', 'AssertionError', 'TypeError', 'SyntaxError', 'AbortError', 'TimeoutError'].includes(error?.name)
        ? error.name
        : 'Error',
      code,
      ...(Number.isSafeInteger(error?.exitCode) ? { exitCode: error.exitCode } : {}),
      ...(commandTree ? { commandTree } : {}),
    });
    if (code === 'DIAGNOSTIC_DEADLINE') report.truncated = true;
  };
  const command = async (args) => {
    const started = now();
    const ms = Math.floor(Math.min(2000, end - started, remaining() - cleanupReserveMs));
    if (ms <= 0) throw Object.assign(Error('Diagnostic allowance exhausted'), { code: 'DIAGNOSTIC_DEADLINE' });
    const result = await run(args, ms);
    const completed = now();
    if (completed >= end || remaining() <= cleanupReserveMs)
      throw Object.assign(Error('Diagnostic allowance exhausted'), { code: 'DIAGNOSTIC_DEADLINE' });
    if (completed >= started + ms)
      throw Object.assign(Error('Diagnostic command acknowledgement arrived late'), {
        code: 'DIAGNOSTIC_COMMAND_TIMEOUT',
      });
    if (result.exitCode !== 0)
      throw Object.assign(Error('Fixture diagnostic command failed'), {
        code: 'DIAGNOSTIC_COMMAND_EXIT',
        exitCode: result.exitCode,
      });
    assert.ok(
      Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr) <= 128 * 1024,
      'Diagnostic output exceeds its bound',
    );
    return result;
  };
  for (const container of containers) {
    let entry;
    try {
      assert.match(container.id, /^[a-f0-9]{64}$/);
      assert.ok(['postgres', 'minio'].includes(container.role));
      const format = `{{json .Id}}\n{{json .Image}}\n{{json (index .Config.Labels "${ownerLabel}")}}\n{{json .State}}`;
      const observed = await command(['inspect', '--format', format, container.id]);
      const [id, image, owner, state] = observed.stdout
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line));
      assert.equal(id, container.id);
      assert.equal(owner, ownerId, 'Foreign fixture diagnostic target');
      if (container.image) assert.equal(image, container.image);
      entry = {
        role: container.role,
        id,
        image,
        state: { running: state.Running, exitCode: state.ExitCode, oomKilled: state.OOMKilled },
      };
      report.containers.push(entry);
    } catch (error) {
      recordError(container.role, 'identity', error);
      if (report.truncated) break;
      continue;
    }
    const observe = async (stage, read) => {
      if (report.truncated) return;
      try {
        await read();
      } catch (error) {
        recordError(container.role, stage, error);
      }
    };
    // Inspect active waits first. A failed log read must not hide this evidence,
    // and a failed SQL read must not prevent collecting the operational log.
    if (container.role === 'postgres' && entry.state.running)
      await observe('postgres-waits', async () => {
        const result = await command([
          'exec',
          container.id,
          'psql',
          '-X',
          '-qAt',
          '-U',
          'postgres',
          '-d',
          'postgres',
          '-c',
          query,
        ]);
        entry.postgres = JSON.parse(result.stdout.trim());
      });
    await observe('logs', async () => {
      const logs = await command(['logs', '--tail', '60', container.id]);
      // Database errors may contain row data/SQL. Keep operational messages only.
      entry.operationalLog = (logs.stdout + logs.stderr)
        .split(/\r?\n/)
        .filter((line) =>
          /^(?:\d{4}-\d\d-\d\d [\d:.]+ [A-Z]+ \[\d+\] )?LOG:\s+(?:checkpoint (?:starting|complete)|database system|starting PostgreSQL|listening on|received (?:fast|smart|immediate) shutdown|shutting down|aborting any active transactions)/.test(
            line,
          ),
        )
        .map((line) => line.replace(/'[^']*'|"[^"]*"/g, '[redacted]'))
        .join('\n')
        .slice(-8192);
    });
    if (report.truncated) break;
  }
  return report;
}
