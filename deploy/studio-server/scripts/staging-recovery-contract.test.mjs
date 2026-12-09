import assert from 'node:assert/strict';
// test-style: fixture-read: Reads only this test's owned recovery/checkpoint temporary files.
import test from 'node:test';
import { fixture, actor, owner } from './test-fixtures/reusable-staging.mjs';
import { waitForStagingCleanup } from './reusable-staging-janitor.mjs';
import { registerProviderWorker } from './qualification/provider-entry.mjs';
import { privateCloudEvidence } from './lib/private-cloud-evidence.mjs';
import { runManagedGateCommand, waitForManagedGateCommands } from './lib/managed-gate-command.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { retained } from './test-fixtures/retained-staging.mjs';
import { ReusableStagingState } from './lib/reusable-staging-state.mjs';
import { qualificationHash } from './lib/runtime-qualification-execution.mjs';
import { recoverStagingOperation } from './lib/staging-independent-recovery.mjs';
import {
  stagingCleanupStatus,
  stagingReceiptHash,
  STAGING_RECOVERY_CONTRACT,
} from './lib/staging-recovery-contract.mjs';
import { sealStagingRecoveryCheckpoint, restoreStagingRecoveryCheckpoint } from './lib/staging-recovery-checkpoint.mjs';
import { finalizeStagingGlobalAdmission } from './lib/staging-global-finalization.mjs';
import { classifyStagingActor, stagingActorLost } from './lib/staging-actor-observation.mjs';
import { ciValidationFixture, focusedBrowserFixture } from './test-fixtures/ci-retained-validation.mjs';
import { joinQualificationTooling } from '../../../scripts/ci/finalize-qualification-tooling.mjs';
import { CI_TOOLING_VALIDATION_CONTRACT, CI_ACTOR_RECOVERY_CONTRACT } from './lib/ci-actor-recovery-validation.mjs';
import { retireStagingActor } from './lib/reusable-staging-cleanup.mjs';
import { recoveryCloudFixture } from './fixtures/actor-recovery-cloud.mjs';
import { getStudioServerReleaseManifestDigest } from './lib/studio-server-release-manifest.mjs';
import { submittedHaReleaseValues, haReleaseValuesArguments } from './lib/ha-release-values.mjs';
import { inspectStagingRecovery } from './inspect-retained-staging-quarantine.mjs';
import { stagingActorJob } from './lib/reusable-staging-coordinator.mjs';
import { stagingSettingsShape } from './lib/reusable-staging-state.mjs';
import {
  actorRecoverySettings,
  verifyStagingActorRecovery,
  finalizeActorRecoveryProof,
  actorRecoveryDisposition,
  cleanupActorRecoveryCluster,
  assertActorRecoveryEngine,
} from './verify-staging-actor-recovery.mjs';
import { packageReusableStaging } from './package-reusable-staging.mjs';
import { settleRetainedStaging } from './lib/retained-staging-cleanup.mjs';
import { freshMinioCommand, nativeStagingOriginProof } from './lib/staging-bootstrap-origin.mjs';
import { spawnSync } from 'node:child_process';
import { waitForActorRecoveryStores, prepareActorRecoveryStores } from './fixtures/actor-recovery-store-readiness.mjs';
import { renderDependencies } from './kubernetes-managed-release-gate.mjs';
import { parseAllDocuments } from 'yaml';
import { createServer as createTcpServer, Socket } from 'node:net';
import { createRequire } from 'node:module';
import { assertLocalEngine } from '../../../scripts/ci/rehearse-source-contracts.mjs';
import { startReadinessPeer } from './test-fixtures/readiness-peer.mjs';

for (const failure of [
  Object.assign(Error('reset'), { code: 'ECONNRESET' }),
  Error('Connection terminated unexpectedly'),
  new TypeError('fetch failed', { cause: Object.assign(Error('socket closed'), { code: 'UND_ERR_SOCKET' }) }),
  Object.assign(Error('service name is not published yet'), { code: 'ENOTFOUND' }),
])
  test(`actor readiness classifies startup observation: ${failure.code ?? failure.cause?.code ?? failure.message}`, async () => {
    let attempts = 0,
      closes = 0;
    await waitForActorRecoveryStores({
      postgresUrl: 'postgres://fixture',
      minioUrl: 'http://fixture',
      timeoutMs: 1000,
      createClient: () => ({
        connect: async () => {
          if (++attempts === 1) throw failure;
        },
        query: async (sql) => assert.equal(sql, 'SELECT 1'),
        end: async () => {
          closes++;
        },
      }),
      fetchImpl: async () => new Response('', { status: 200 }),
    });
    assert.equal(attempts, 2);
    assert.equal(closes, 2);
  });

test('actor readiness rejects an invalid health endpoint without waiting out the budget', async () => {
  let attempts = 0;
  await assert.rejects(
    waitForActorRecoveryStores({
      postgresUrl: 'postgres://fixture',
      minioUrl: 'http://fixture',
      timeoutMs: 1000,
      createClient: () => ({
        connect: async () => {
          attempts++;
        },
        query: async () => {},
        end: async () => {},
      }),
      fetchImpl: async () => new Response('', { status: 403 }),
    }),
    /403/,
  );
  assert.equal(attempts, 1);
});

test(
  'actor readiness closes the real pg transport after an unacknowledged graceful shutdown',
  { timeout: 4000 },
  async (t) => {
    const peer = await startReadinessPeer({ holdClose: true });
    t.after(() => peer.close());
    const Client = createRequire(new URL('../../../packages/studio-server-api/package.json', import.meta.url))(
      'pg',
    ).Client;
    const sockets = [];
    await assert.rejects(
      waitForActorRecoveryStores({
        postgresUrl: peer.databaseUrl,
        minioUrl: 'http://fixture',
        timeoutMs: 1000,
        createClient: (config) => {
          return new Client({
            ...config,
            stream: () => {
              const socket = config.stream();
              assert.ok(socket instanceof Socket);
              sockets.push(socket);
              return socket;
            },
          });
        },
        fetchImpl: async () => new Response('', { status: 200 }),
      }),
      /deadline exceeded|not ready/,
    );
    assert.deepEqual(peer.queries, ['SELECT 1']);
    assert.equal(sockets.length, 1);
    assert.equal(sockets[0].closed, true);
  },
);

test('actor recovery admits the actual standard runner while the local profile retains its separate memory floor', () => {
  // Main 48005317381, job 147273048602: 4 CPUs, Total Memory 15.61GiB.
  const endpoint = 'unix:///var/run/docker.sock',
    info = { OSType: 'linux', NCPU: 4, MemTotal: Math.floor(15.61 * 1024 ** 3) };
  assert.doesNotThrow(() => assertActorRecoveryEngine(endpoint, info));
  assert.doesNotThrow(() => assertActorRecoveryEngine(endpoint, { ...info, MemTotal: 15 * 1024 ** 3 }));
  assert.throws(() => assertLocalEngine(endpoint, info), /16 GiB/);
  for (const change of [{ OSType: 'windows' }, { NCPU: 2 }, { MemTotal: 15 * 1024 ** 3 - 1 }])
    assert.throws(() => assertActorRecoveryEngine(endpoint, { ...info, ...change }));
  assert.throws(() => assertActorRecoveryEngine('tcp://remote:2375', info), /Only a local/);
});

test('store readiness observes TCP and authenticated reads before the one seed', async () => {
  const pg = parseAllDocuments(renderDependencies('fixture'))
    .map((d) => d.toJS())
    .find((o) => o.kind === 'Deployment' && o.metadata.name === 'release-gate-postgres');
  const command = pg.spec.template.spec.containers[0].readinessProbe.exec.command;
  assert.equal(command[command.indexOf('-h') + 1], '127.0.0.1');
  let attempts = 0,
    closes = 0,
    health = 0;
  await waitForActorRecoveryStores({
    postgresUrl: 'fixture',
    minioUrl: 'http://fixture',
    timeoutMs: 1000,
    createClient: () => ({
      connect: async () => {
        if (++attempts === 1) throw Object.assign(Error(), { code: 'ECONNREFUSED' });
      },
      query: async (sql) => assert.equal(sql, 'SELECT 1'),
      end: async () => {
        closes++;
      },
    }),
    fetchImpl: async () => new Response('', { status: ++health === 1 ? 503 : 200 }),
  });
  assert.equal(attempts, 3);
  assert.equal(closes, 3);
  attempts = 0;
  await assert.rejects(
    waitForActorRecoveryStores({
      postgresUrl: 'fixture',
      minioUrl: 'http://fixture',
      createClient: () => ({
        connect: async () => {
          attempts++;
          throw Object.assign(Error('bad credentials'), { code: '28P01' });
        },
        end: async () => {},
      }),
      fetchImpl: async () => assert.fail('A failed authentication must not advance'),
    }),
    /bad credentials/,
  );
  assert.equal(attempts, 1);
});

test('store readiness observes the actual pg connection-timeout error without replaying a seed', async (t) => {
  const clients = new Set();
  const server = createTcpServer((socket) => {
    clients.add(socket);
    socket.on('close', () => clients.delete(socket));
    socket.on('error', () => {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    for (const socket of clients) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  const Client = createRequire(new URL('../../../packages/studio-server-api/package.json', import.meta.url))(
    'pg',
  ).Client;
  let attempts = 0,
    ended = 0,
    observed;
  const queries = [];
  await waitForActorRecoveryStores({
    postgresUrl: 'postgres://fixture',
    minioUrl: 'http://fixture',
    timeoutMs: 2000,
    createClient: (options) => {
      attempts++;
      if (attempts === 1) {
        const client = new Client({
          ...options,
          connectionString: `postgres://fixture:fixture@127.0.0.1:${server.address().port}/fixture`,
          connectionTimeoutMillis: 50,
        });
        const connect = client.connect.bind(client),
          end = client.end.bind(client);
        client.connect = async () => {
          try {
            await connect();
          } catch (error) {
            observed = error;
            throw error;
          }
        };
        client.end = async () => {
          ended++;
          await end();
        };
        return client;
      }
      return {
        connect: async () => {},
        query: async (sql) => queries.push(sql),
        end: async () => {
          ended++;
        },
      };
    },
    fetchImpl: async () => ({ status: 200, body: { cancel: async () => {} } }),
  });
  assert.equal(observed.message, 'timeout expired');
  assert.equal(observed.code, undefined);
  assert.equal(attempts, 2);
  assert.equal(ended, 2);
  assert.deepEqual(queries, ['SELECT 1']);
});

test('only unclassified pg read deadlines repeat; credential errors with deadline text still fail immediately', async () => {
  let clients = 0,
    closed = 0;
  await waitForActorRecoveryStores({
    postgresUrl: 'postgres://fixture',
    minioUrl: 'http://fixture',
    timeoutMs: 2000,
    createClient: () => {
      const first = ++clients === 1;
      return {
        connect: async () => {},
        query: async (sql) => {
          assert.equal(sql, 'SELECT 1');
          if (first) throw Error('Query read timeout');
        },
        end: async () => {
          closed++;
        },
      };
    },
    fetchImpl: async () => ({ status: 200, body: { cancel: async () => {} } }),
  });
  assert.equal(clients, 2);
  assert.equal(closed, 2);
  const denied = Object.assign(Error('timeout expired'), { cause: { code: '28P01' } });
  clients = 0;
  await assert.rejects(
    waitForActorRecoveryStores({
      postgresUrl: 'postgres://fixture',
      minioUrl: 'http://fixture',
      timeoutMs: 2000,
      createClient: () => {
        clients++;
        return {
          connect: async () => {
            throw denied;
          },
          end: async () => {},
        };
      },
      fetchImpl: async () => assert.fail('Permanent PostgreSQL failure cannot proceed'),
    }),
    (error) => error === denied,
  );
  assert.equal(clients, 1);
});

test('actor store preparation acknowledges the real production disruption guards before installation', async (t) => {
  const f = await retained(t);
  await f.state.arm(actor);
  const namespace = (await f.state.namespace({ create: true })).metadata.name;
  for (const object of parseAllDocuments(renderDependencies(namespace)).map((d) => d.toJS())) {
    if (object.kind === 'Deployment') {
      object.spec.template.spec.volumes = [
        { name: 'data', persistentVolumeClaim: { claimName: object.metadata.name } },
      ];
      f.store(`/apis/apps/v1/namespaces/${namespace}/deployments/${object.metadata.name}`, object);
    }
  }
  const originalJson = f.state.api.json.bind(f.state.api);
  f.state.api.json = async (method, resource, body) => {
    if (method === 'POST' && body?.kind === 'PodDisruptionBudget') {
      body = structuredClone(body);
      body.metadata.generation = 1;
      body.status = {
        observedGeneration: 1,
        expectedPods: 1,
        currentHealthy: 1,
        desiredHealthy: 1,
        disruptionsAllowed: 0,
      };
    }
    return originalJson(method, resource, body);
  };
  await prepareActorRecoveryStores({
    state: f.state,
    postgresUrl: 'fixture',
    minioUrl: 'http://fixture',
    createClient: () => ({ connect: async () => {}, query: async () => {}, end: async () => {} }),
    fetchImpl: async () => new Response('', { status: 200 }),
  });
  const guards = (await f.state.read()).record.storeDisruptionGuards;
  assert.equal(guards?.phase, 'held', 'The fixture omitted production store protection');
  assert.equal(Object.keys(guards.guards).length, 2);
  for (const [name, binding] of Object.entries(guards.guards)) {
    const budget = f.objects.get(`/apis/policy/v1/namespaces/${namespace}/poddisruptionbudgets/${name}`);
    assert.equal(budget.metadata.uid, binding.uid);
    assert.equal(budget.metadata.ownerReferences[0].uid, binding.deploymentUid);
  }
});

test('owned cluster cleanup reconciles the original late exits without forcing running nodes or replaying deletion', async () => {
  const cluster = 'rivet-actor-recovery-aabbccdd',
    ids = ['a'.repeat(64), 'b'.repeat(64)];
  const nodes = ids.map((id) => ({
    id,
    cluster,
    state: { Status: 'running', Running: true, Pid: 100, Paused: false, Restarting: false, Dead: false },
  }));
  let deletions = 0;
  const removals = [];
  const result = await cleanupActorRecoveryCluster({
    cluster,
    ids,
    deadline: Date.now() + 2000,
    readNodes: async () => structuredClone(nodes),
    deleteCluster: async () => {
      deletions++;
      for (const node of nodes) Object.assign(node.state, { Status: 'exited', Running: false, Pid: 0, ExitCode: 137 });
      throw Error('could not kill container: did not receive an exit event');
    },
    removeStoppedNode: async (id) => {
      const index = nodes.findIndex((node) => node.id === id);
      assert.equal(nodes[index].state.Status, 'exited');
      assert.equal(nodes[index].state.Pid, 0);
      removals.push(id);
      nodes.splice(index, 1);
    },
  });
  assert.equal(result.state, 'removed');
  assert.equal(result.reconciled, true);
  assert.equal(deletions, 1);
  assert.deepEqual(removals, ids);
});

test('owned cleanup rejects foreign nodes, running nodes and late absence without replay or extra time', async () => {
  const cluster = 'rivet-actor-recovery-aabbccdd',
    id = 'a'.repeat(64);
  for (const scenario of [
    'foreign-id',
    'foreign-cluster',
    'running',
    'live-pid',
    'paused',
    'restarting',
    'late-absence',
    'late-initial-empty',
  ]) {
    let time = Date.now(),
      deletions = 0,
      removals = 0,
      reads = 0;
    const deadline = time + 1000;
    const node = {
      id: scenario === 'foreign-id' ? 'b'.repeat(64) : id,
      cluster: scenario === 'foreign-cluster' ? 'foreign' : cluster,
      state: { Status: 'running', Running: true, Pid: 100, Paused: false, Restarting: false, Dead: false },
    };
    if (['live-pid', 'paused', 'restarting'].includes(scenario))
      Object.assign(node.state, {
        Status: 'exited',
        Running: false,
        Pid: scenario === 'live-pid' ? 100 : 0,
        Paused: scenario === 'paused',
        Restarting: scenario === 'restarting',
      });
    await assert.rejects(
      cleanupActorRecoveryCluster({
        cluster,
        ids: [id],
        deadline,
        now: () => time,
        readNodes: async () => {
          reads++;
          if (reads > 1 || scenario === 'late-initial-empty') time = deadline;
          if (scenario === 'late-initial-empty') return [];
          return scenario === 'late-absence' && reads > 1 ? [] : [node];
        },
        deleteCluster: async () => {
          deletions++;
          throw Error('Unconfirmed original deletion');
        },
        removeStoppedNode: async () => {
          removals++;
        },
      }),
    );
    assert.equal(removals, 0, scenario);
    assert.equal(deletions, scenario.startsWith('foreign') || scenario === 'late-initial-empty' ? 0 : 1, scenario);
  }
});

test('a lost stopped-node removal reply is observed without sending the removal again', async () => {
  const cluster = 'rivet-actor-recovery-aabbccdd',
    id = 'a'.repeat(64);
  let nodes = [
      {
        id,
        cluster,
        state: { Status: 'exited', Running: false, Pid: 0, Paused: false, Restarting: false, Dead: false },
      },
    ],
    removals = 0;
  const result = await cleanupActorRecoveryCluster({
    cluster,
    ids: [id],
    deadline: Date.now() + 1000,
    readNodes: async () => structuredClone(nodes),
    deleteCluster: async () => {
      throw Error('Original Kind reply unconfirmed');
    },
    removeStoppedNode: async () => {
      removals++;
      nodes = [];
      throw Error('Removal reply lost');
    },
  });
  assert.equal(result.state, 'removed');
  assert.equal(removals, 1);
  assert.equal(result.unconfirmedRemoveReplies.length, 1);
});

test('an uncommitted stopped-node removal is not replayed after an uncertain reply', async () => {
  const cluster = 'rivet-actor-recovery-aabbccdd',
    id = 'a'.repeat(64),
    node = {
      id,
      cluster,
      state: { Status: 'exited', Running: false, Pid: 0, Paused: false, Restarting: false, Dead: false },
    };
  let time = Date.now(),
    removals = 0;
  const deadline = time + 1000;
  await assert.rejects(
    cleanupActorRecoveryCluster({
      cluster,
      ids: [id],
      deadline,
      now: () => time,
      readNodes: async () => {
        if (removals) time = deadline;
        return [node];
      },
      deleteCluster: async () => {
        throw Error('Original Kind reply unconfirmed');
      },
      removeStoppedNode: async () => {
        removals++;
        throw Error('Removal outcome unknown');
      },
    }),
  );
  assert.equal(removals, 1);
});

test('proof cleanup preserves the original error and still runs when evidence saving fails', async () => {
  const original = Error('original seed failed'),
    cleanup = Error('node exit unconfirmed'),
    saved = [];
  await assert.rejects(
    finalizeActorRecoveryProof({
      proof: { outcome: 'failed' },
      primary: original,
      cleanup: async () => {
        assert.equal(saved[0].primaryFailure.message, original.message);
        throw cleanup;
      },
      save: async (proof) => saved.push(structuredClone(proof)),
    }),
    (error) => error instanceof AggregateError && error.errors[0] === original && error.errors[1] === cleanup,
  );
  assert.equal(saved.at(-1).cleanup.state, 'unconfirmed');
  let removed = 0;
  await assert.rejects(
    finalizeActorRecoveryProof({
      proof: { outcome: 'passed' },
      cleanup: async () => {
        removed++;
        return { state: 'removed' };
      },
      save: async () => {
        throw Error('disk unavailable');
      },
    }),
    AggregateError,
  );
  assert.equal(removed, 1);
});

test(
  'native MinIO emptiness inspection handles hidden data and metadata without external utilities',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'minio-origin-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const run = () =>
      spawnSync(freshMinioCommand[0], [...freshMinioCommand.slice(1, -1), directory], { encoding: 'utf8' });
    await fs.mkdir(path.join(directory, '.minio.sys'));
    assert.equal(run().stdout, 'empty');
    for (const file of ['original-recording', '.hidden-recording', '..hidden-recording']) {
      await fs.writeFile(path.join(directory, file), 'original');
      assert.notEqual(run().status, 0);
      await fs.unlink(path.join(directory, file));
    }
    await fs.symlink(path.join(directory, 'absent'), path.join(directory, '.dangling-recording'));
    assert.notEqual(run().status, 0);
  },
);

test('a terminal installation Job cannot settle while its original child is still running', async (t) => {
  const f = await recoveryFixture(t),
    namespace = f.state.operation.retainedApplication.namespace;
  await retireStagingActor(f.state, async (_label, check) => assert.ok(await check()), { expired: false });
  f.objects.set(`/apis/batch/v1/namespaces/${namespace}/jobs/original-hook`, {
    metadata: { name: 'original-hook', namespace, uid: 'hook-job' },
    status: { active: 0, conditions: [{ type: 'Failed', status: 'True' }] },
  });
  f.objects.set(`/api/v1/namespaces/${namespace}/pods/original-hook-pod`, {
    metadata: {
      name: 'original-hook-pod',
      namespace,
      uid: 'hook-pod',
      ownerReferences: [{ kind: 'Job', uid: 'hook-job' }],
    },
    spec: { containers: [{ name: 'migration' }] },
    status: { phase: 'Running', containerStatuses: [{ name: 'migration', state: { running: {} } }] },
  });
  await assert.rejects(
    settleRetainedStaging(f.state, owner, async (_label, check) => assert.ok(await check())),
    /installation Job child/,
  );
  assert.notEqual((await f.state.read()).record.acceptedWorkSettled, true);
  const child = f.objects.get(`/api/v1/namespaces/${namespace}/pods/original-hook-pod`);
  child.status.phase = 'Failed';
  await assert.rejects(
    settleRetainedStaging(f.state, owner, async (_label, check) => assert.ok(await check())),
    /installation Job child/,
  );
  child.status.containerStatuses[0].state = { terminated: { exitCode: 1 } };
  await settleRetainedStaging(f.state, owner, async (_label, check) => assert.ok(await check()));
  assert.equal((await f.state.read()).record.acceptedWorkSettled, true);
});

test('both controller fixture configurations pass real staging admission before allocating a cluster', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'actor-proof-settings-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const publication = {
    actor: { image: 'ghcr.io/fixture/actor@sha256:' + 'a'.repeat(64) },
    minio: { image: 'ghcr.io/fixture/minio@sha256:' + 'b'.repeat(64) },
  };
  for (const index of [0, 1]) {
    const settings = actorRecoverySettings(publication, { index });
    assert.ok(settings.hostname.endsWith('.' + settings.domain));
    assert.equal(settings.runnerNamespace, 'rivet-staging-proof-runner');
    assert.equal(settings.retainedApplication.namespace, `rivet-staging-proof-app-${index}`);
    await packageReusableStaging({
      settings,
      output: path.join(directory, `case-${index}`),
      janitorImage: 'ghcr.io/fixture/janitor@sha256:' + 'c'.repeat(64),
      googleServiceAccount: 'fixture@isolated-staging.iam.gserviceaccount.com',
    });
  }
  assert.throws(() => actorRecoverySettings({ ...publication, minio: { image: 'unversioned' } }));
  const file = path.join(directory, 'local-publication.json');
  await fs.writeFile(
    file,
    JSON.stringify({ ...publication, protocol: 0, releaseEligible: false, sourceSha: 'a'.repeat(40) }),
  );
  await assert.rejects(
    verifyStagingActorRecovery({ publicationFile: file, output: 'never-created' }),
    /explicit --mirror/,
  );
});

test('optional staging control placement renders only the actor and preserves its bounded policy', async (t) => {
  const f = await recoveryFixture(t);
  const settings = { ...f.state.settings, actorImage: 'ghcr.io/fixture/actor@sha256:' + 'a'.repeat(64) };
  const before = stagingActorJob(f.state.operation, settings);
  const profile = stagingSettingsShape({
    ...settings,
    actorPlacement: { key: 'rivet.dev/qualification-control', value: 'staging-controller' },
  });
  const proposed = stagingActorJob(f.state.operation, profile);
  assert.deepEqual(proposed.spec.template.spec.nodeSelector, {
    'rivet.dev/qualification-control': 'staging-controller',
  });
  assert.equal(before.spec.template.spec.nodeSelector, undefined);
  assert.equal(proposed.spec.backoffLimit, 0);
  assert.equal(proposed.spec.podReplacementPolicy, 'Failed');
  assert.equal(proposed.spec.template.spec.terminationGracePeriodSeconds, 120);
  assert.deepEqual(
    proposed.spec.template.spec.containers[0].resources,
    before.spec.template.spec.containers[0].resources,
  );
  assert.throws(() =>
    stagingSettingsShape({ ...settings, actorPlacement: { key: 'kubernetes.io/arch', value: 'amd64' } }),
  );
});

test('original recovery can be observed before prepare and terminal without acquiring mutation authority', async (t) => {
  const f = await recoveryFixture(t);
  const report = await inspectStagingRecovery({
    settings: f.state.settings,
    operation: f.state.operation,
    terminal: { phase: 'prepare', startedAt: f.state.operation.startedAt },
    get: async (resource) =>
      resource.includes('/events?') ? { items: [], metadata: {} } : f.api.json('GET', resource),
    lockMetadata: async () => ({ generation: '123' }),
  });
  assert.equal(report.actorObservation.state, 'absent');
  assert.equal(report.completion.handoffComplete, false);
  assert.equal(report.admission.state, 'present');
  assert.equal(report.recoveryAuthorized, false);
  assert.equal(report.nextReleaseEligible, false);
  assert.equal((await f.state.read()).record.recovery, undefined);
});

test('checkpoint restore rejects foreign bindings and missing or changed original bytes', async (t) => {
  const f = await recoveryFixture(t),
    { object, record } = await f.state.read();
  const bytes = Buffer.from('{"original":"baseline"}'),
    sha256 = createHash('sha256').update(bytes).digest('hex');
  const descriptor = {
    protocol: 1,
    operationId: f.state.operation.operationId,
    inputHash: f.state.operation.inputHash,
    registryUid: object.metadata.uid,
    namespaceUid: record.namespaceUid,
    actorUid: record.actor.uid,
    file: 'staging-data-baseline.json',
    bytes: bytes.length,
    sha256,
    generation: '123',
  };
  const evidence = {
    read: async (_file, options) => {
      assert.equal(options.sha256, sha256);
      assert.equal(options.generation, '123');
      return { bytes };
    },
  };
  for (const key of ['registryUid', 'namespaceUid', 'actorUid', 'sha256', 'generation']) {
    await f.state.change((r) => {
      r.dataProvenance = { baseline: { sha256 } };
      r.recoveryCheckpoints = { [descriptor.file]: { ...descriptor, [key]: 'foreign' } };
    });
    await assert.rejects(restoreStagingRecoveryCheckpoint(f.state, evidence, f.directoryRoot));
  }
  await f.state.change((r) => {
    r.recoveryCheckpoints = { [descriptor.file]: descriptor };
  });
  await assert.rejects(
    restoreStagingRecoveryCheckpoint(
      f.state,
      {
        read: async () => {
          throw Error('missing original');
        },
      },
      f.directoryRoot,
    ),
    /missing original/,
  );
  await restoreStagingRecoveryCheckpoint(f.state, evidence, f.directoryRoot);
  assert.deepEqual(await fs.readFile(path.join(f.directoryRoot, descriptor.file)), bytes);
});

test('Helm intent binds overlay values and explicit overrides as actually submitted', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'helm-intent-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const overlay = path.join(directory, 'overlay.yaml');
  await fs.writeFile(
    overlay,
    'api:\n  replicas: 2\n  resources:\n    requests:\n      cpu: 200m\n    limits:\n      memory: 1Gi\nlist: [old]\n',
  );
  assert.deepEqual(
    await submittedHaReleaseValues({ api: { resources: { requests: { cpu: '500m' } } }, list: ['new'] }, overlay),
    { api: { replicas: 2, resources: { requests: { cpu: '500m' }, limits: { memory: '1Gi' } } }, list: ['new'] },
  );
});

test('cleanup-only Helm cannot install, rerun migration hooks or prune original release history', () => {
  const config = { context: 'original', release: 'rivet-qualification', namespace: 'owned' };
  const options = { chartDirectory: 'original-chart', overlay: 'original-overlay' };
  const normal = haReleaseValuesArguments(config, 'values.json', options);
  assert.ok(normal.includes('--install'));
  assert.ok(!normal.includes('--no-hooks'));
  const cleanup = haReleaseValuesArguments(config, 'values.json', { ...options, allowInstall: false });
  assert.ok(!cleanup.includes('--install'));
  assert.ok(cleanup.includes('--no-hooks'), 'Recovery must not rerun the chart pre-upgrade migration hooks');
  assert.equal(cleanup[cleanup.indexOf('--history-max') + 1], '0');
});

test('real cloud adapter reconciles an actual lost conditional DELETE response', async () => {
  const ownerBytes = Buffer.from('original-owner'),
    cloud = await recoveryCloudFixture(ownerBytes, { lostReply: true });
  try {
    await cloud.evidence.assertOwner('123', ownerBytes);
    await assert.rejects(cloud.evidence.release('123'));
    assert.equal(await cloud.evidence.lockMetadata(), null);
    assert.equal(cloud.deletes(), 1);
  } finally {
    await cloud.close();
  }
});

test('an expired recovery cannot claim a fresh mutation window', async (t) => {
  const f = await recoveryFixture(t);
  await f.state.change((r) => {
    r.recovery = {
      contract: STAGING_RECOVERY_CONTRACT,
      startedAt: new Date(Date.now() - 5000).toISOString(),
      deadline: new Date(Date.now() - 1).toISOString(),
    };
  });
  const before = structuredClone((await f.state.read()).record);
  await assert.rejects(recoverStagingOperation(f.state, owner, { directoryRoot: f.directoryRoot }), /deadline expired/);
  assert.deepEqual((await f.state.read()).record, before);
});

test('cleanup admission and bounded API views retain the same physical owner fence', async (t) => {
  const f = await recoveryFixture(t);
  await assert.rejects(f.state.claimCleanup(owner, { recovering: true }), /original actor exit proof/);
  await retireStagingActor(f.state, async (_label, check) => assert.ok(await check()));
  await f.state.claimCleanup(owner, { recovering: true });
  f.state.fenceCleanup(owner);
  const scoped = f.state.api.withTimeout(1000);
  const pod = f.objects.get(`/api/v1/namespaces/${owner.namespace}/pods/${owner.name}`);
  pod.status.containerStatuses[0] = { name: 'janitor', containerID: 'container://replacement', state: { running: {} } };
  await assert.rejects(scoped.json('PUT', '/never-dispatched', {}), /container is no longer running/);
});

test('a second cleanup-owner retirement never adopts the first owner exit proof', async (t) => {
  const f = await recoveryFixture(t);
  await retireStagingActor(f.state, async (_label, check) => assert.ok(await check()));
  await f.state.claimCleanup(owner, { recovering: true });
  let previous = owner;
  for (const index of [2, 3]) {
    f.objects.delete(`/api/v1/namespaces/${previous.namespace}/pods/${previous.name}`);
    const next = { namespace: owner.namespace, name: `cleanup-${index}`, uid: `cleanup-uid-${index}` };
    f.store(`/api/v1/nodes/cleanup-node-${index}`, {
      metadata: { name: `cleanup-node-${index}`, uid: `node-${index}` },
      status: { conditions: [{ type: 'Ready', status: 'True' }] },
    });
    f.store(`/api/v1/namespaces/${next.namespace}/pods/${next.name}`, {
      metadata: next,
      spec: { nodeName: `cleanup-node-${index}` },
      status: { containerStatuses: [{ name: 'janitor', containerID: `container://${index}`, state: { running: {} } }] },
    });
    const state = new ReusableStagingState(f.api, f.state.settings, f.state.operation);
    await state.claimCleanup(next, { recovering: true });
    assert.equal((await state.read()).record.cleanupOwner.uid, next.uid);
    assert.equal((await state.read()).record.cleanupOwnerExit.writer.uid, previous.uid);
    previous = next;
  }
});

test('unknown original fixture work preserves data and cannot become a successful idle recovery', async (t) => {
  const f = await recoveryFixture(t);
  await f.state.change((r) => {
    r.fixtureFolder = { relativePath: r.operation.operationId, namespaceId: 'original-folder' };
  });
  let context = 0;
  await assert.rejects(
    recoverStagingOperation(f.state, owner, {
      directoryRoot: f.directoryRoot,
      createContext: async () => {
        context++;
      },
    }),
    /fixture command outcome remains unknown/,
  );
  const record = (await f.state.read()).record;
  assert.equal(record.recovery.hold.boundary, 'application-settlement');
  assert.equal(record.acceptedWorkSettled, undefined);
  assert.equal(record.fixtureFolderDelete, undefined);
  assert.equal(record.recoveryReceipt, undefined);
  assert.equal(context, 0);
});

test('canonical tooling validation requires both independent proofs and exact cleanup/image/source bindings', () => {
  const candidate = focusedBrowserFixture().input.manifest;
  const publication = {
    protocol: 1,
    validationContract: CI_TOOLING_VALIDATION_CONTRACT,
    sourceSha: 'a'.repeat(40),
    runId: '123',
    runAttempt: 1,
    actor: { image: 'ghcr.io/valerypopoff/rivet2.0-studio-server/qualification@sha256:' + 'b'.repeat(64) },
    janitor: {
      image: 'ghcr.io/valerypopoff/rivet2.0-studio-server/qualification-janitor@sha256:' + 'c'.repeat(64),
      runtimeSha256: 'd'.repeat(64),
    },
  };
  const compact = ciValidationFixture(publication, candidate);
  const cases = ['idle', 'held'].map((disposition, index) => ({
    disposition,
    operationId: `rivet-q-${index + 1}-1`,
    registryUid: `registry-${index}`,
    namespaceUid: `namespace-${index}`,
    actorJobUid: `job-${index}`,
    actorPodUid: `actor-${index}`,
    actorNodeUid: 'worker-node',
    cleanupOwnerUid: 'janitor',
    driverBundleSha256: 'e'.repeat(64),
    dispatches: 1,
    qualificationOutcome: 'failed',
    handoffComplete: disposition === 'idle',
    holdBoundary: disposition === 'held' ? 'application-settlement' : undefined,
    originalActorAbsent: true,
    originalJobAbsent: true,
    orphanedChildProved: true,
    replayed: false,
    recordingsPreserved: true,
    preemptionReason: 'Preempted',
    recoveryMs: 1000,
    receiptSha256: 'f'.repeat(64),
    originalAdmissionClosed: disposition === 'idle',
  }));
  const recovery = {
    protocol: 1,
    contract: CI_ACTOR_RECOVERY_CONTRACT,
    outcome: 'passed',
    sourceSha: publication.sourceSha,
    publicationDigest: qualificationHash(publication),
    applicationManifestDigest: getStudioServerReleaseManifestDigest(candidate),
    elapsedMs: 300000,
    actorImage: publication.actor.image,
    janitorImage: publication.janitor.image,
    janitorRuntimeSha256: publication.janitor.runtimeSha256,
    driverBundleSha256: qualificationHash(cases.map((c) => c.driverBundleSha256)),
    runId: '123',
    runAttempt: 1,
    cluster: 'rivet-actor-recovery-unit',
    clusterUid: 'unit-cluster',
    provider: 'kind-controller-boundary',
    cases,
    cleanup: { state: 'removed', ids: ['1'.repeat(64), '2'.repeat(64)], elapsedMs: 1000 },
  };
  assert.equal(joinQualificationTooling(compact, recovery, publication, candidate).outcome, 'passed');
  for (const change of [
    (r) => {
      r.protocol = 0;
    },
    (r) => {
      r.outcome = 'skipped';
    },
    (r) => {
      r.sourceSha = '9'.repeat(40);
    },
    (r) => {
      r.applicationManifestDigest = 'sha256:' + '9'.repeat(64);
    },
    (r) => {
      r.elapsedMs = 780001;
    },
    (r) => {
      r.cleanup.elapsedMs = 120001;
    },
    (r) => {
      r.actorImage += 'foreign';
    },
    (r) => {
      r.janitorRuntimeSha256 = '9'.repeat(64);
    },
    (r) => {
      r.cleanup.state = 'owned';
    },
    (r) => {
      r.cleanup.ids.pop();
    },
    (r) => {
      r.cases[0].replayed = true;
    },
    (r) => {
      r.cases[0].dispatches++;
    },
    (r) => {
      r.cases[0].handoffComplete = false;
    },
    (r) => {
      r.cases[1].holdBoundary = 'unknown';
    },
  ]) {
    const changed = structuredClone(recovery);
    change(changed);
    assert.throws(() => joinQualificationTooling(compact, changed, publication, candidate));
  }
  assert.throws(() => joinQualificationTooling(compact, undefined, publication, candidate));
  assert.throws(
    () =>
      joinQualificationTooling(
        compact,
        recovery,
        { ...publication, validationContract: 'retained-lifecycle-v2' },
        candidate,
      ),
    /downgrade/,
  );
});

async function recoveryFixture(t) {
  const f = await retained(t);
  const configuration = {
    ...f.state.settings,
    recoveryContract: STAGING_RECOVERY_CONTRACT,
    evidenceBucket: 'local-recovery-fixture',
  };
  const { inputHash: _hash, ...input } = f.state.operation;
  input.recovery = {
    contract: STAGING_RECOVERY_CONTRACT,
    maxRecoveryMs: 600000,
    evidenceBucket: configuration.evidenceBucket,
    lockGeneration: '123',
    cleanupDeadline: new Date(Date.parse(input.expiresAt) + 3600000).toISOString(),
  };
  const state = new ReusableStagingState(f.api, configuration, { ...input, inputHash: qualificationHash(input) });
  const health = f.objects.get(
    `/api/v1/namespaces/${configuration.controlNamespace}/configmaps/rivet-qualification-janitor-health`,
  );
  health.data.health = JSON.stringify({
    ...JSON.parse(health.data.health),
    recoveryContract: STAGING_RECOVERY_CONTRACT,
  });
  f.objects.get(`/api/v1/namespaces/${owner.namespace}/pods/${owner.name}`).status.containerStatuses = [
    { name: 'janitor', containerID: 'container://janitor-original', state: { running: {} } },
  ];
  await state.arm(actor);
  await state.namespace({ create: true });
  const registry = await state.read();
  await state.change((r) => {
    // This recovery fixture models an acknowledged fresh installation. An
    // early legacy failure without that evidence has a separate hold below.
    r.bootstrapOrigin = {
      protocol: 1,
      operationId: r.operation.operationId,
      registryUid: registry.object.metadata.uid,
      namespaceUid: r.namespaceUid,
      observedAt: new Date().toISOString(),
      stores: ['release-gate-minio', 'release-gate-postgres'].map((name) => ({
        name,
        empty: true,
        claimUid: name + '-claim',
        volumeUid: name + '-volume',
        deploymentUid: name + '-deployment',
        podUid: name + '-pod',
        containerId: name + '-container',
      })),
    };
    r.dataProvenanceOrigin = {
      namespaceUid: r.namespaceUid,
      registryUid: registry.object.metadata.uid,
      operationId: r.operation.operationId,
    };
    r.dataProvenanceOriginProof = nativeStagingOriginProof(r, registry.object.metadata.uid);
    r.workers.push({ id: 'original-prepare', phase: 'prepare', closed: false });
  });
  f.objects.delete(`/api/v1/namespaces/${actor.namespace}/pods/${actor.name}`);
  const directoryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-recovery-test-'));
  t.after(() => fs.rm(directoryRoot, { recursive: true, force: true }));
  return { ...f, state, directoryRoot };
}

test('independent recovery cannot declare idle without an acknowledged data origin', async (t) => {
  const f = await recoveryFixture(t);
  await f.state.change((r) => {
    delete r.bootstrapOrigin;
    delete r.dataProvenanceOrigin;
    delete r.dataProvenanceOriginProof;
  });
  await assert.rejects(
    recoverStagingOperation(f.state, owner, {
      directoryRoot: f.directoryRoot,
      createContext: async () => recoveryContext(f),
    }),
    /origin/i,
  );
  assert.notEqual((await f.state.application.read()).record.phase, 'idle');
  assert.equal(stagingCleanupStatus((await f.state.read()).record).idle, false);
});

test('actor readiness and unrelated preemption do not establish actor loss', () => {
  const pod = { metadata: { uid: actor.uid }, status: { phase: 'Running', conditions: [] } };
  assert.equal(
    stagingActorLost(classifyStagingActor(pod, actor, [{ involvedObject: { uid: 'foreign' }, reason: 'Preempted' }])),
    false,
  );
  pod.status.phase = 'Failed';
  assert.equal(
    classifyStagingActor(pod, actor, [{ involvedObject: { uid: actor.uid }, reason: 'Preempted' }]).state,
    'preempted',
  );
  assert.equal(classifyStagingActor({ ...pod, metadata: { uid: 'replacement' } }, actor).state, 'replaced');
});

for (const healthy of [false, true])
  test(`independent recovery preserves failed qualification and reaches ${healthy ? 'original predecessor idle' : 'partial-install quarantine'}`, async (t) => {
    const f = await recoveryFixture(t);
    let calls = 0;
    const options = {
      directoryRoot: f.directoryRoot,
      createContext: async () => {
        calls++;
        if (!healthy) throw Error('Original Helm revision remains pending');
        return {
          cleanupManifest: {},
          providerValues: { release: { production: { manifestDigest: f.state.operation.predecessorManifestDigest } } },
          reconcileInstallation: async () => {},
          retainedSecrets: async () => {},
          loadWorkflowKey: async () => {},
          verifyProtectedProxyAvailability: async () => {},
          verifyRetainedInstallation: async () => {},
          readyPublic: async () => {},
          releaseStoreProtection: async () => {},
          close: async () => {},
        };
      },
    };
    const outcome = await recoverStagingOperation(f.state, owner, options);
    assert.equal(outcome.handoffComplete, true);
    assert.equal(outcome.idle, healthy);
    assert.equal(outcome.disposition, healthy ? 'idle' : 'quarantined');
    const record = (await f.state.read()).record;
    if (healthy) assert.equal(actorRecoveryDisposition(record, 'idle'), record);
    else assert.throws(() => actorRecoveryDisposition(record, 'idle'), /quarantined/);
    assert.equal(record.recoveryReceipt.qualificationOutcome, 'failed');
    assert.equal(record.workers[0].failed, true);
    assert.equal(record.workers[0].outcome, 'unknown-no-replay');
    assert.equal(record.workers[0].retirementHash, stagingReceiptHash(record.writerStopped));
    assert.equal(record.retainedCleanup.manifestDigest, f.state.operation.predecessorManifestDigest);
    assert.equal((await recoverStagingOperation(f.state, owner, options)).handoffComplete, true);
    assert.equal(calls, 1, 'A completed recovery must not repeat cleanup');
    const physicalOnly = structuredClone(record);
    delete physicalOnly.recoveryReceipt;
    assert.equal(stagingCleanupStatus(physicalOnly).handoffComplete, false);
    const forged = structuredClone(record);
    forged.writerStopped = true;
    assert.equal(stagingCleanupStatus(forged).handoffComplete, false);
  });

function loseReply(api, matches, message) {
  let lost = false;
  const wrap = (client) => ({
    ...client,
    ...(client.withTimeout ? { withTimeout: (...args) => wrap(client.withTimeout(...args)) } : {}),
    json: async (...args) => {
      const result = await client.json(...args);
      const [method, url, body] = args;
      if (!lost && matches(method, url, body)) {
        lost = true;
        throw Error(message);
      }
      return result;
    },
  });
  return wrap(api);
}

function recoveryContext(f) {
  return {
    cleanupManifest: {},
    providerValues: { release: { production: { manifestDigest: f.state.operation.predecessorManifestDigest } } },
    reconcileInstallation: async () => {},
    retainedSecrets: async () => {},
    loadWorkflowKey: async () => {},
    verifyProtectedProxyAvailability: async () => {},
    verifyRetainedInstallation: async () => {},
    readyPublic: async () => {},
    releaseStoreProtection: async () => {},
    close: async () => {},
  };
}

async function lostFinishFixture(t) {
  const f = await recoveryFixture(t);
  f.state.api = loseReply(
    f.state.api,
    (method, url, body) =>
      method === 'PUT' && url === f.state.application.path && JSON.parse(body.data.record).phase === 'idle',
    'original finish acknowledgement lost',
  );
  await assert.rejects(
    recoverStagingOperation(f.state, owner, {
      directoryRoot: f.directoryRoot,
      createContext: async () => recoveryContext(f),
    }),
    /original finish acknowledgement lost/,
  );
  assert.equal((await f.state.application.read()).record.phase, 'idle');
  assert.ok((await f.state.read()).record.recovery.hold);
  return f;
}

test('lost predecessor finish acknowledgement uses the original recovery receipt, not the candidate assumption', async (t) => {
  const f = await lostFinishFixture(t);
  assert.notEqual(f.state.operation.predecessorManifestDigest, f.state.operation.candidateManifestDigest);
  assert.equal(await f.state.application.reconcileAcquisition(), true);
  assert.equal(
    (await f.state.read()).record.retainedCleanup.manifestDigest,
    f.state.operation.predecessorManifestDigest,
  );
});

test('a held completed finish is reconciled within its original window without repeating cleanup', async (t) => {
  const f = await lostFinishFixture(t);
  const before = (await f.state.read()).record;
  const deletes = f.requests.filter((r) => r.method === 'DELETE').length;
  const result = await recoverStagingOperation(f.state, owner, {
    directoryRoot: f.directoryRoot,
    createContext: async () => assert.fail('Completed cleanup must not run again'),
  });
  assert.equal(result.handoffComplete, true);
  const after = (await f.state.read()).record;
  assert.equal(actorRecoveryDisposition(after, 'idle'), after);
  assert.equal(after.recovery.deadline, before.recovery.deadline);
  assert.deepEqual(after.recovery.reconciledHold.hold, before.recovery.hold);
  assert.equal(after.recoveryReceipt.qualificationOutcome, 'failed');
  assert.equal(f.requests.filter((r) => r.method === 'DELETE').length, deletes);
  assert.equal(
    f.requests.filter(
      (r) =>
        r.method === 'PUT' &&
        r.pathname === f.state.application.path &&
        JSON.parse(r.input.data.record).phase === 'idle',
    ).length,
    1,
  );
});

test('foreign or unproved finish evidence cannot reopen a held recovery', async (t) => {
  for (const field of ['application', 'nonce', 'namespace', 'manifest', 'application-manifest', 'writer', 'contract']) {
    const f = await lostFinishFixture(t);
    if (field === 'writer' || field === 'contract') {
      await f.state.change((r) => {
        if (field === 'writer') r.writerStopped = true;
        else r.recovery.contract = 'foreign';
      });
    } else {
      const object = f.objects.get(f.state.application.path);
      const value = JSON.parse(object.data.record);
      if (field === 'application') object.metadata.uid = 'foreign';
      if (field === 'nonce') value.nonce = 'foreign';
      if (field === 'namespace') value.namespaceUid = 'foreign';
      if (field === 'manifest') value.lastReceipt.manifestDigest = value.manifestDigest = 'sha256:' + 'f'.repeat(64);
      if (field === 'application-manifest') value.manifestDigest = f.state.operation.candidateManifestDigest;
      object.data.record = JSON.stringify(value);
    }
    const requests = f.requests.length;
    await assert.rejects(
      recoverStagingOperation(f.state, owner, {
        directoryRoot: f.directoryRoot,
        createContext: async () => assert.fail('Foreign completion must not authorize cleanup'),
      }),
    );
    assert.equal((await f.state.read()).record.recoveryReceipt, undefined, field);
    assert.equal(
      f.requests.slice(requests).some((r) => r.method !== 'GET'),
      false,
      field,
    );
  }
});

test('a completed finish cannot renew an expired recovery window', async (t) => {
  const f = await lostFinishFixture(t);
  const before = (await f.state.read()).record;
  const requests = f.requests.length;
  await assert.rejects(
    recoverStagingOperation(f.state, owner, {
      directoryRoot: f.directoryRoot,
      now: () => Date.parse(before.recovery.deadline),
      createContext: async () => assert.fail('Expired recovery must not resume cleanup'),
    }),
    /expired/,
  );
  assert.equal(
    f.requests.slice(requests).some((r) => r.method !== 'GET'),
    false,
  );
  assert.equal((await f.state.read()).record.recovery.deadline, before.recovery.deadline);
});

test('a lost final receipt reply preserves its durable handoff instead of adding a contradictory hold', async (t) => {
  const f = await recoveryFixture(t);
  f.state.api = loseReply(
    f.state.api,
    (method, url, body) =>
      method === 'PUT' &&
      url.endsWith('/' + f.state.operation.operationId) &&
      !!JSON.parse(body.data.record).recoveryReceipt,
    'terminal receipt acknowledgement lost',
  );
  let contexts = 0;
  const options = {
    directoryRoot: f.directoryRoot,
    createContext: async () => {
      contexts++;
      return recoveryContext(f);
    },
  };
  await assert.rejects(recoverStagingOperation(f.state, owner, options), /terminal receipt acknowledgement lost/);
  const record = (await f.state.read()).record;
  assert.equal(actorRecoveryDisposition(record, 'idle'), record);
  assert.equal((await recoverStagingOperation(f.state, owner, options)).handoffComplete, true);
  assert.equal(contexts, 1);
});

test('unknown actor node produces a durable hold without renewing the recovery window', async (t) => {
  const f = await recoveryFixture(t);
  f.objects.get('/api/v1/nodes/staging-node').status.conditions[0].status = 'Unknown';
  await assert.rejects(recoverStagingOperation(f.state, owner, { directoryRoot: f.directoryRoot }), /node state/);
  const before = (await f.state.read()).record;
  assert.ok(before.recovery.hold);
  assert.equal(before.writerStopped, undefined);
  assert.equal(
    (await recoverStagingOperation(f.state, owner, { directoryRoot: f.directoryRoot })).hold.reason,
    'independent-recovery-unconfirmed',
  );
  assert.equal((await f.state.read()).record.recovery.deadline, before.recovery.deadline);
});

test('global finalization reconciles a lost DELETE reply and never deletes a successor generation', async (t) => {
  const f = await recoveryFixture(t);
  await recoverStagingOperation(f.state, owner, {
    directoryRoot: f.directoryRoot,
    createContext: async () => ({
      cleanupManifest: {},
      providerValues: { release: { production: { manifestDigest: f.state.operation.predecessorManifestDigest } } },
      reconcileInstallation: async () => {},
      retainedSecrets: async () => {},
      loadWorkflowKey: async () => {},
      verifyProtectedProxyAvailability: async () => {},
      verifyRetainedInstallation: async () => {},
      readyPublic: async () => {},
      releaseStoreProtection: async () => {},
      close: async () => {},
    }),
  });
  let deletes = 0;
  const cloud = {
    assertOwner: async (g) => assert.equal(g, '123'),
    release: async () => {
      deletes++;
      throw Error('reply lost');
    },
    lockMetadata: async () => ({ generation: '999' }),
  };
  assert.equal(
    (await finalizeStagingGlobalAdmission(f.state, cloud, Buffer.from('original'))).originalAdmissionClosed,
    true,
  );
  await finalizeStagingGlobalAdmission(f.state, cloud, Buffer.from('original'));
  assert.equal(deletes, 1);
});

test('checkpoint sealing requires original bytes before durable acknowledgement', async () => {
  const operation = { operationId: 'rivet-q-1-1', inputHash: 'original' },
    bytes = Buffer.from('{"original":true}');
  const checkpoint = {
    protocol: 1,
    ...operation,
    registryUid: 'registry',
    namespaceUid: 'namespace',
    actorUid: 'actor',
    file: 'staging-data-baseline.json',
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  let uploads = 0,
    acknowledged = 0;
  const options = {
    operation,
    registryUid: 'registry',
    actorUid: 'actor',
    read: async () => bytes,
    publish: async () => {
      uploads++;
      return '123';
    },
    acknowledge: async (_c, g) => {
      assert.equal(g, '123');
      acknowledged++;
    },
  };
  await assert.rejects(
    sealStagingRecoveryCheckpoint(checkpoint, { ...options, read: async () => Buffer.from('wrong') }),
  );
  assert.equal(uploads, 0);
  await sealStagingRecoveryCheckpoint(checkpoint, options);
  assert.equal(uploads, 1);
  assert.equal(acknowledged, 1);
});

test('native command timeout is enforced and its owned process is joined', async () => {
  await assert.rejects(
    runManagedGateCommand(process.execPath, ['-e', 'setTimeout(()=>process.stdout.write("late"),5000)'], {
      timeoutMs: 50,
      capture: true,
      maxOutputBytes: 1024,
    }),
    /timeout|deadline/i,
  );
  await waitForManagedGateCommands();
});

test('janitor rejects readiness returned after its observation deadline', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  await assert.rejects(
    waitForStagingCleanup('late ready', async () => {
      t.mock.timers.tick(180001);
      return true;
    }),
    /Janitor blocked/,
  );
});

test('janitor cancellation prevents even its first readiness request', async () => {
  let calls = 0;
  await assert.rejects(
    waitForStagingCleanup(
      'cancelled',
      async () => {
        calls++;
        return true;
      },
      () => true,
    ),
    /Janitor blocked/,
  );
  assert.equal(calls, 0);
});

test('cleanup takeover requires the previous owner node exit proof', async (t) => {
  const f = await fixture(t);
  await f.state.arm(actor);
  await f.state.claimCleanup(owner);
  f.objects.delete(`/api/v1/namespaces/${owner.namespace}/pods/${owner.name}`);
  f.objects.get('/api/v1/nodes/staging-node').status.conditions[0].status = 'Unknown';
  const next = { ...owner, name: 'next-cleanup', uid: 'next-cleanup-uid' };
  f.store(`/api/v1/namespaces/${next.namespace}/pods/${next.name}`, {
    metadata: next,
    spec: { nodeName: 'next-node' },
  });
  f.store('/api/v1/nodes/next-node', {
    metadata: { name: 'next-node', uid: 'next-node-uid' },
    status: { conditions: [{ type: 'Ready', status: 'True' }] },
  });
  await assert.rejects(f.state.claimCleanup(next), /node|exit proof/i);
  assert.equal((await f.state.read()).record.cleanupOwner.uid, owner.uid);
});

test('unacknowledged phase parent disappearance does not close its possible descendants', async () => {
  const prior = { id: '393:4817884', pid: 393, startTicks: '4817884', phase: 'prepare', closed: false };
  const record = { actor, workers: [prior] };
  const state = { read: async () => ({ record }), change: async (fn) => fn(record) };
  await assert.rejects(
    registerProviderWorker(state, actor, { id: '500:90000', phase: 'settle', closed: false }, async () => {
      throw Object.assign(Error('parent gone'), { code: 'ENOENT' });
    }),
    /retire|command.tree|unacknowledged/i,
  );
  assert.equal(prior.closed, false);
  assert.equal(record.workers.length, 1);
});

test('private cloud evidence awaits metadata credentials and preserves synchronous providers', async () => {
  for (const asynchronous of [false, true]) {
    let requests = 0;
    const cloud = privateCloudEvidence({
      bucket: 'local-recovery-fixture',
      prefix: 'qualification',
      token: asynchronous ? async () => 'synthetic-token' : () => 'synthetic-token',
      fetchImpl: async (_url, options) => {
        requests++;
        assert.equal(options.headers.authorization, 'Bearer synthetic-token');
        return { status: 204 };
      },
    });
    await cloud.release('123');
    assert.equal(requests, 1);
  }
});
