import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assertQualifiedCapacityInstallation,
  createInstalledCapacityAdapter,
  readOperatorChild,
} from './qualification-capacity-adapter.mjs';
import { createDeadline, readCapacityPolicy } from './qualification-capacity-wait.mjs';
import { createQualificationGithubApi } from './qualification-github-api.mjs';
import { runOperator } from './qualification-operator.mjs';
import { operatorReadValue, operatorReadUnsettled, safeReadFailure } from './qualification-read-failure.mjs';
import { assertPreparedRelease, readPreparedRelease } from './qualification-packet-binding.mjs';

const approvalName = 'CAPACITY-WAIT-APPROVAL.private.json';
const scopeName = 'QUALIFICATION-SCOPE.private.json';
const root = fileURLToPath(new URL('../../', import.meta.url));

function journal(directory) {
  const filename = (name) => {
    assert.match(name, /^[A-Z0-9-]+\.private\.json$/i);
    return path.join(directory, name);
  };
  return {
    exists: async (name) => {
      try {
        assert.ok((await fs.lstat(filename(name))).isFile(), 'Expected a regular journal receipt');
        return true;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return false;
      }
    },
    read: async (name) => {
      const file = filename(name);
      assert.ok((await fs.lstat(file)).isFile(), 'Private receipt must be a regular file');
      return JSON.parse(await fs.readFile(file, { encoding: 'utf8', signal: AbortSignal.timeout(15000) }));
    },
    create: (name, data) => fs.writeFile(filename(name), JSON.stringify(data), { flag: 'wx', mode: 0o600 }),
    update: (name, data) => fs.writeFile(filename(name), JSON.stringify(data), { mode: 0o600 }),
  };
}

async function approvedScope(files, name) {
  const scope = await files.read(name);
  const { requestSha256, ...approved } = scope;
  assert.equal(
    createHash('sha256').update(JSON.stringify(approved)).digest('hex'),
    requestSha256,
    'Scope differs from its independently approved digest',
  );
  assert.equal(scope.approved, true);
  assert.equal(scope.attempts, 1);
  assert.equal(scope.deployProduction, false);
  assert.match(scope.releasePacketDigest ?? '', /^sha256:[a-f0-9]{64}$/, 'The host requires a packet-bound approval');
  assert.ok(scope.capacityWait, 'The host requires the reviewed capacity policy');
  return scope;
}

/** A single installation entry. Only runOperator owns admission and dispatch. */
export async function runPacketQualification({ mode, directory, read, api, signal, progress }) {
  assert.ok(['approval-inputs', 'prepare', 'execute', 'observe'].includes(mode));
  assert.ok(
    path.isAbsolute(directory) && (await fs.realpath(directory)) === directory,
    'Supply the real private operation directory',
  );
  if (mode === 'approval-inputs') return (await readPreparedRelease(directory)).approvalInputs;
  const files = journal(directory);
  const scope = await approvedScope(files, mode === 'prepare' ? approvalName : scopeName);
  const operatorDirectory = path.join(directory, 'operator');
  const checkAdoption = async (context) => {
    const proof = await files.read('CAPACITY-ADOPTION.private.json');
    const identity = await read('installation-identity', context);
    assertQualifiedCapacityInstallation(proof, identity);
    context.check();
  };
  const checkApproval = async () => {
    assert.deepEqual(await approvedScope(files, approvalName), scope, 'Independent approval changed');
  };
  if (mode === 'prepare') {
    assert.ok(!(await files.exists(scopeName)), 'A frozen scope already exists');
    const policy = readCapacityPolicy(scope);
    const deadline = createDeadline({ cutoff: policy.pollBy, signal, label: 'Prepare approved scope' });
    try {
      await deadline.run(async (ctx) => {
        await assertPreparedRelease(directory, scope);
        await checkAdoption(ctx);
        assert.equal(
          (await read('prepare-context', ctx)).requestSha256,
          scope.requestSha256,
          'Preflight checked another scope',
        );
        await checkApproval();
        ctx.check();
        await fs.mkdir(operatorDirectory, { mode: 0o700 });
        ctx.check();
        await files.create(scopeName, scope);
      });
      return { scopePrepared: true, operationId: scope.operationId };
    } finally {
      deadline.dispose();
    }
  }
  assert.equal(
    await fs.realpath(operatorDirectory),
    operatorDirectory,
    'Journal must remain in the operation directory',
  );
  const store = journal(operatorDirectory);
  if (mode === 'observe') {
    const github = await runOperator({ api, store, scope, observeOnly: true, progress });
    const deadline = createDeadline({ durationMs: 30000, signal, label: 'Read-only staging recovery' });
    try {
      const recovery = await deadline.run((ctx) => read('recovery-observation', ctx));
      assert.equal(recovery?.outcome, 'recovery-observed');
      assert.equal(recovery.recoveryAuthorized, false);
      return { ...github, recovery };
    } catch {
      return { ...github, recovery: { outcome: 'unconfirmed', recoveryAuthorized: false, nextReleaseEligible: false } };
    } finally {
      deadline.dispose();
    }
  }
  const capacity = createInstalledCapacityAdapter({ scope, read });
  const inspectTargets = capacity.inspectTargets;
  capacity.inspectTargets = async (ctx) => {
    await checkApproval();
    await checkAdoption(ctx);
    return inspectTargets(ctx);
  };
  return runOperator({
    api,
    store,
    scope,
    packetDirectory: directory,
    capacity,
    signal,
    progress,
    preflight: async (ctx) => {
      const report = await read('full-preflight', ctx);
      assert.equal(report.requestSha256, scope.requestSha256, 'Preflight checked another scope');
      await checkApproval();
      await checkAdoption(ctx);
      return report;
    },
  });
}

async function cli() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { operation: { type: 'string' }, reader: { type: 'string' } },
  });
  assert.equal(positionals.length, 1);
  const [mode] = positionals;
  assert.ok(values.operation && path.isAbsolute(values.operation), 'Supply --operation');
  const directory = path.resolve(values.operation);
  if (mode === 'approval-inputs') return runPacketQualification({ mode, directory });
  assert.ok(values.reader && path.isAbsolute(values.reader), 'Supply the installed read provider');
  const reader = await fs.realpath(values.reader);
  const rel = path.relative(await fs.realpath(directory), reader);
  assert.ok(
    (rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) && (await fs.stat(reader)).isFile(),
    'The read provider must be installed outside the operation directory',
  );
  const children = new Set();
  let unsettled = false;
  const read = async (action, context) => {
    const task = readOperatorChild({
      entry: pathToFileURL(reader),
      action,
      cwd: root,
      operationDirectory: directory,
      context,
    });
    children.add(task);
    try {
      const reply = await task;
      return operatorReadValue(reply, action);
    } catch (error) {
      if (error.code === 'OPERATOR_READ_UNSETTLED') unsettled = true;
      throw error;
    } finally {
      children.delete(task);
    }
  };
  let credential, pendingCredential;
  const api = createQualificationGithubApi({
    repository: 'valerypopoff/rivet2.0',
    token: async (ctx) => {
      if (!credential) {
        pendingCredential ??= read('github-credential', ctx)
          .then((token) => {
            assert.ok(typeof token === 'string' && token.length, 'Installation did not supply a GitHub credential');
            credential = token;
          })
          .finally(() => {
            pendingCredential = undefined;
          });
        await pendingCredential;
      }
      ctx.check();
      return credential;
    },
  });
  const controller = new AbortController();
  const cancel = () => controller.abort(new Error('Staging activation cancelled'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  let failure;
  try {
    return await runPacketQualification({
      mode,
      directory,
      read,
      api,
      signal: controller.signal,
      progress: (value) => console.log(JSON.stringify(value)),
    });
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
    await Promise.allSettled([...children]); // Owned children have a finite stop/settlement window.
    if (unsettled) throw operatorReadUnsettled(failure, 'inspection');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  cli()
    .then((result) => {
      console.log(JSON.stringify(result));
      if (result.conclusion && result.conclusion !== 'success') process.exitCode = 1;
    })
    .catch((error) => {
      // Private comparisons and provider error messages may contain installation data.
      const message =
        error.code === 'ERR_ASSERTION' && error.generatedMessage === false
          ? error.message.split('\n')[0]
          : 'Inspect the private installation and operation receipts.';
      const detail =
        error.readerFailure || String(error.code).startsWith('OPERATOR_READ_')
          ? JSON.stringify(safeReadFailure(error, 'inspection'))
          : message;
      console.error('Staging operator stopped. ' + detail);
      process.exitCode = 1;
    });
