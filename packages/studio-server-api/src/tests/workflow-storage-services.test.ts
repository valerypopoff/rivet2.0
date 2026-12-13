import assert from 'node:assert/strict';
import test from 'node:test';
import {
  WorkflowStorageServices,
  type ManagedWorkflowResources,
  type WorkflowStorageServiceDependencies,
} from '../routes/workflows/storage-services.js';
import { createDeferred } from './helpers/managed-backend-harness.js';

function managedResources(events: string[]) {
  const health = {},
    evaluations = {};
  return {
    projects: {},
    bundles: {},
    publications: {},
    references: {},
    recordings: {},
    execution: {},
    initialize: async () => {
      events.push('initialize');
    },
    drain: async () => {
      events.push('stop-producers');
    },
    dispose: async () => {
      events.push('close');
    },
    beginRetirement: () => {
      events.push('retire');
    },
    drainAcceptedWork: async () => {
      events.push('drain-accepted');
    },
    getLLMProfileHealthStore: async () => health,
    getEvaluationStore: async () => evaluations,
  };
}

function fixture() {
  const events: string[] = [];
  const managed = managedResources(events);
  let constructions = 0;
  const dependencies: WorkflowStorageServiceDependencies = {
    createManaged: () => {
      const instance = constructions++ === 0 ? managed : managedResources(events);
      return instance as unknown as ManagedWorkflowResources;
    },
    flushRecordings: async () => {
      events.push('flush-recordings');
    },
    flushRecordingOutcomes: async () => {
      events.push('flush-outcomes');
    },
  };
  return {
    owner: new WorkflowStorageServices(dependencies),
    managed,
    dependencies,
    events,
    constructions: () => constructions,
  };
}

test('all repository contracts share one owner; installations remain independent', async () => {
  const first = fixture(),
    second = fixture();
  const kinds = ['projects', 'bundles', 'publications', 'references', 'recordings', 'execution'] as const;
  const repos = await Promise.all(kinds.map((kind) => first.owner.getRepository(kind)));
  for (const [index, kind] of kinds.entries()) {
    assert.equal(repos[index], first.managed[kind]);
    assert.equal(await first.owner.getRepository(kind), repos[index]);
    assert.notEqual(await second.owner.getRepository(kind), repos[index]);
  }
  assert.equal(second.constructions(), 1);
  assert.equal(first.constructions(), 1);
  await Promise.all([first.owner.dispose(), second.owner.dispose()]);
  assert.throws(() => first.owner.getManaged(), /shutting down/);
});

test('shutdown cancels deferred construction before opening resources', async () => {
  const f = fixture();
  const rejected = assert.rejects(f.owner.getRepository('projects'), /shutting down/);
  await f.owner.dispose();
  await rejected;
  assert.equal(f.constructions(), 0);
  assert.deepEqual(f.events, ['flush-recordings', 'flush-outcomes']);
});

test('retirement reaches a late owner and accepted work drains before final shutdown', async () => {
  const f = fixture();
  f.owner.beginRetirement();
  await f.owner.initialize();
  await f.owner.drainAcceptedWork();
  await f.owner.dispose();
  assert.deepEqual(f.events, [
    'retire',
    'initialize',
    'retire',
    'drain-accepted',
    'stop-producers',
    'flush-recordings',
    'flush-outcomes',
    'close',
  ]);
});

test('a failed recording drain retains the owner and its stores', async () => {
  const f = fixture();
  await f.owner.getManaged();
  f.dependencies.flushRecordings = async () => {
    throw new Error('unsettled recordings');
  };
  const closing = f.owner.dispose();
  await assert.rejects(closing, /unsettled recordings/);
  assert.equal(f.owner.dispose(), closing);
  assert.equal(f.owner.phase, 'draining');
  assert.deepEqual(f.events, ['initialize', 'stop-producers']);
});

test('managed shutdown fences producer startup before waiting for initialization', async () => {
  const f = fixture();
  const started = createDeferred<void>();
  const gate = createDeferred<void>();
  let stopping = false;
  f.managed.initialize = async () => {
    f.events.push('initialize');
    started.resolve();
    await gate.promise;
    if (!stopping) f.events.push('producer-start');
  };
  f.managed.drain = async () => {
    stopping = true;
    f.events.push('stop-producers');
    await gate.promise;
  };
  const initialized = f.owner.initialize();
  const rejected = assert.rejects(initialized, /shutting down/);
  await started.promise;
  const disposed = f.owner.dispose();
  assert.equal(stopping, true);
  gate.resolve();
  await Promise.all([disposed, rejected]);
  assert.deepEqual(f.events, ['initialize', 'stop-producers', 'flush-recordings', 'flush-outcomes', 'close']);
  assert.equal(f.owner.phase, 'closed');
});

test('shutdown stops producers before persistence, retaining stores until evidence settles', async () => {
  const f = fixture();
  const managed = await f.owner.getManaged();
  const health = await managed.getLLMProfileHealthStore();
  const evaluations = await managed.getEvaluationStore();
  f.dependencies.flushRecordings = async () => {
    const draining = await f.owner.getManaged();
    assert.equal(draining, managed);
    assert.equal(await draining.getLLMProfileHealthStore(), health);
    assert.equal(await draining.getEvaluationStore(), evaluations);
    assert.equal(await f.owner.getRepository('recordings'), managed.recordings);
    assert.throws(() => f.owner.initialize(), /shutting down/);
    f.events.push('flush-recordings');
  };
  await Promise.all([f.owner.dispose(), f.owner.dispose()]);
  assert.deepEqual(f.events, ['initialize', 'stop-producers', 'flush-recordings', 'flush-outcomes', 'close']);
});

test('startup and first repository lookup share one attempt through failure, cleanup and retry', async () => {
  const f = fixture();
  const gate = createDeferred<void>();
  const cleaning = createDeferred<void>();
  let closes = 0;
  const failure = new Error('initialization failed');
  f.managed.initialize = async () => {
    throw failure;
  };
  f.managed.dispose = async () => {
    closes++;
    cleaning.resolve();
    await gate.promise;
  };
  const startup = f.owner.initialize();
  const managed = f.owner.getManaged();
  const projects = f.owner.getRepository('projects');
  await cleaning.promise;
  const recordings = f.owner.getRepository('recordings');
  assert.equal(f.constructions(), 1);
  const failed = [startup, managed, projects, recordings].map((pending) =>
    assert.rejects(pending, (error) => error === failure),
  );
  gate.resolve();
  await Promise.all(failed);
  const [, replacement] = await Promise.all([f.owner.initialize(), f.owner.getRepository('projects')]);
  assert.notEqual(replacement, f.managed.projects);
  assert.equal(replacement, (await f.owner.getManaged()).projects);
  assert.equal(f.constructions(), 2);
  await f.owner.dispose();
  assert.equal(closes, 1);
});

test('unknown cleanup outcome retains the failed owner and blocks replacement', async () => {
  const f = fixture();
  f.managed.initialize = async () => {
    throw new Error('initialization failed');
  };
  let closes = 0;
  f.managed.dispose = async () => {
    closes++;
    throw new Error('worker termination unknown');
  };
  await assert.rejects(f.owner.getManaged(), AggregateError);
  await assert.rejects(f.owner.getManaged(), AggregateError);
  assert.equal(f.constructions(), 1);
  await assert.rejects(f.owner.dispose(), /worker termination unknown/);
  assert.equal(closes, 2, 'shutdown must still attempt disposal of the retained owner');
  await assert.rejects(f.owner.getManaged(), AggregateError);
  assert.equal(f.owner.phase, 'draining');
});

test('unconfirmed managed termination retains the existing owner and keeps it fenced', async () => {
  const f = fixture();
  await f.owner.getManaged();
  f.managed.dispose = async () => {
    throw new Error('Managed termination unknown');
  };
  const closing = f.owner.dispose();
  await assert.rejects(closing, /termination unknown/);
  assert.equal(f.owner.dispose(), closing);
  assert.equal(f.owner.phase, 'draining');
  assert.equal(await f.owner.getManaged(), f.managed);
  assert.equal(f.constructions(), 1);
});
