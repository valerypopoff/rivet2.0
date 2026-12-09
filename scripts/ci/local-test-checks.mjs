import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { readJsonArtifact } from './rehearse-source-contracts.mjs';

function assertScope({ check, source, runId, files, runtime, platform }) {
  assert.match(check?.id ?? '', /^[a-z][a-z0-9-]*$/, 'Missing Node check identity');
  assert.ok(Array.isArray(check.command) && check.command.length > 0, 'Missing Node check command');
  assert.ok(typeof check.cwd === 'string' && (check.config === null || typeof check.config === 'string'));
  assert.match(source?.sha ?? '', /^[a-f0-9]{40}$/, 'Missing Node check source');
  assert.match(source?.tree ?? '', /^[a-f0-9]{40}$/, 'Missing Node check tree');
  assert.ok(typeof runId === 'string' && runId.length > 0, 'Missing Node check run');
  assert.ok(typeof runtime === 'string' && ['linux', 'win32', 'darwin'].includes(platform));
  assert.ok(Array.isArray(files) && files.length > 0, 'Missing Node check files');
  assert.ok(
    files.every(
      (file) => typeof file === 'string' && file.length > 0 && !path.posix.isAbsolute(file) && !file.startsWith('../'),
    ),
  );
  assert.equal(new Set(files).size, files.length, 'Duplicate expected Node check files');
}

export function assertNodeCheck(report, scope) {
  assertScope(scope);
  const { check, source, runId, files, runtime, platform } = scope;
  assert.equal(report?.id, check.id, 'Wrong Node check identity');
  assert.deepEqual(report.source, source, `${check.id}: report belongs to another source`);
  assert.equal(report.runId, runId, `${check.id}: report belongs to another run`);
  assert.deepEqual(report.command, check.command, `${check.id}: wrong command`);
  for (const [key, expected] of Object.entries({ cwd: check.cwd, config: check.config, runtime, platform }))
    assert.equal(report[key], expected, `${check.id}: wrong ${key}`);
  assert.ok(Number.isSafeInteger(report.durationMs) && report.durationMs >= 0, `${check.id}: missing duration`);
  assert.ok(
    Array.isArray(report.execArgv) && report.execArgv.every((arg) => typeof arg === 'string'),
    'Missing Node runner arguments',
  );
  assert.ok(report.execArgv.includes('--test'), 'Missing Node test runner');
  assert.ok(
    !report.execArgv.some(
      (arg, index) =>
        /^--test-(?:name-pattern|skip-pattern|only|shard)(?:=|$)/.test(arg) ||
        (arg === '--test-isolation' && report.execArgv[index + 1] !== 'process') ||
        (arg.startsWith('--test-isolation=') && arg !== '--test-isolation=process'),
    ),
    `${check.id}: tests were filtered or shared their module cache`,
  );
  assert.ok(Array.isArray(report.files), `${check.id}: missing completed files`);
  assert.deepEqual(
    report.files.map(({ file }) => file).sort(),
    [...files].sort(),
    `${check.id}: incomplete file coverage`,
  );
  assert.ok(
    report.files.every(({ success }) => success === true),
    `${check.id}: a file did not complete successfully`,
  );
  assert.equal(report.summary?.success, true, `${check.id}: suite did not finish successfully`);
  const counts = report.summary.counts;
  for (const key of ['tests', 'passed', 'failed', 'skipped', 'cancelled', 'todo'])
    assert.ok(Number.isSafeInteger(counts?.[key]) && counts[key] >= 0, `${check.id}: invalid count ${key}`);
  assert.ok(counts.tests > 0 && counts.passed === counts.tests, `${check.id}: suite is empty or incomplete`);
  for (const key of ['failed', 'skipped', 'cancelled', 'todo'])
    assert.equal(counts[key], 0, `${check.id}: reported ${key}`);
  return report;
}

export function assertNodeChecks(reports, scopes) {
  assert.ok(Array.isArray(reports), 'Missing Node check results');
  assert.ok(Array.isArray(scopes) && scopes.length > 0, 'Missing required Node checks');
  for (const scope of scopes) assertScope(scope);
  const required = scopes.map(({ check }) => check.id).sort();
  assert.equal(new Set(required).size, required.length, 'Duplicate required Node checks');
  assert.deepEqual(reports.map((report) => report?.id).sort(), required, 'Incomplete or duplicated Node checks');
  for (const scope of scopes)
    assertNodeCheck(
      reports.find((report) => report.id === scope.check.id),
      scope,
    );
}

// The caller owns one phase deadline and the existing process/cleanup machinery.
// This loop must not reset the clock between source and compiled storage checks.
export async function runNodeChecks(scopes, { root, reportDirectory, deadline, execute, results = [] }) {
  assert.ok(Array.isArray(scopes) && scopes.length > 0, 'Missing required Node checks');
  for (const scope of scopes) assertScope(scope);
  const ids = scopes.map(({ check }) => check.id);
  assert.equal(new Set(ids).size, ids.length, 'Duplicate required Node checks');
  assert.ok(!results.some((result) => ids.includes(result.id)), 'Refusing to repeat a Node check');
  for (const scope of scopes) {
    const { check } = scope;
    const reportFile = path.join(reportDirectory, `${check.id}.json`);
    assert.ok(!fs.lstatSync(reportFile, { throwIfNoEntry: false }), 'Refusing to reuse a Node check report');
    deadline.remaining();
    const started = performance.now();
    const reporter = pathToFileURL(path.join(root, 'scripts/ci/local-test-report.mjs')).href;
    const files = check.fileArgs ?? scope.files.map((file) => path.posix.relative(check.cwd, file));
    await execute(
      [
        ...check.command,
        '--test-reporter',
        reporter,
        '--test-reporter-destination',
        'stdout',
        '--test-reporter-destination',
        reportFile,
        ...files,
      ],
      {
        deadline,
        log: check.log ?? `${check.id}.tap`,
        env: {
          RIVET_CHECK_ID: check.id,
          RIVET_CHECK_ROOT: root,
          RIVET_CHECK_SHA: scope.source.sha,
          RIVET_CHECK_TREE: scope.source.tree,
          RIVET_LOCAL_TRANSITION_OWNER: scope.runId,
          TSX_TSCONFIG_PATH: check.config === null ? undefined : path.join(root, check.config),
        },
      },
    );
    deadline.remaining();
    const report = {
      ...readJsonArtifact(reportFile, 1024 * 1024),
      command: [...check.command],
      durationMs: Math.round(performance.now() - started),
    };
    assertNodeCheck(report, scope);
    deadline.remaining();
    results.push(report);
  }
  return results;
}
