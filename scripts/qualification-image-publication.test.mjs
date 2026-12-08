import assert from 'node:assert/strict';
import test from 'node:test';
// test-style: fixture-read: Only temporary archive fixtures are read by this test.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  publicationInputs,
  verifyPublicationArchive,
  preparePublicationOutput,
  runPublicationCommand,
  pushPublicationImage,
} from './qualification-image-publication.mjs';

const env = {
  GITHUB_REF: 'refs/heads/main',
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_SHA: 'a'.repeat(40),
  GITHUB_REPOSITORY: 'Owner/Repo',
  GITHUB_RUN_ID: '123',
  GITHUB_RUN_ATTEMPT: '1',
  ACTOR_IMAGE_ID: `sha256:${'b'.repeat(64)}`,
  ACTOR_ARCHIVE_SHA256: 'c'.repeat(64),
  JANITOR_IMAGE_ID: `sha256:${'e'.repeat(64)}`,
  JANITOR_ARCHIVE_SHA256: 'f'.repeat(64),
  JANITOR_RUNTIME_SHA256: '1'.repeat(64),
  MINIO_ARCHIVE_SHA256: 'd'.repeat(64),
};

test('publication retries only unknown blobs with the same image and requires matching digest acknowledgement', async () => {
  const id = `sha256:${'a'.repeat(64)}`;
  const digest = `sha256:${'b'.repeat(64)}`;
  const repository = 'ghcr.io/fixture/qualification';
  const tag = `${repository}:exact-run-attempt`;
  const unknownBlob = Object.assign(new Error('registry blob missing'), { status: 1, stderr: 'unknown blob\n' });
  let pushes = 0;
  let currentId = id;
  let failure;
  let receipt = `${repository}@${digest}`;
  const waits = [];
  const options = {
    wait: async (ms) => {
      waits.push(ms);
    },
    run: (_program, args) => {
      if (args[0] === 'tag') {
        assert.deepEqual(args, ['tag', id, tag]);
        return '';
      }
      if (args[0] === 'push') {
        pushes++;
        assert.equal(args[1], tag);
        if (failure) throw failure;
        if (pushes === 1) throw unknownBlob;
        return `digest: ${digest}`;
      }
      assert.deepEqual(args.slice(0, 3), ['image', 'inspect', tag]);
      return args.at(-1) === '{{.Id}}' ? currentId : JSON.stringify([receipt]);
    },
  };
  assert.equal(await pushPublicationImage(id, repository, tag, options), receipt);
  assert.equal(pushes, 2);
  assert.deepEqual(waits, [1000]);
  pushes = 0;
  waits.length = 0;
  failure = unknownBlob;
  await assert.rejects(pushPublicationImage(id, repository, tag, options), (error) => error === unknownBlob);
  assert.equal(pushes, 3);
  assert.deepEqual(waits, [1000, 2000]);
  for (const stderr of ['denied', 'unknown blob\nunauthorized']) {
    pushes = 0;
    failure = Object.assign(new Error('must not retry'), { status: 1, stderr });
    await assert.rejects(pushPublicationImage(id, repository, tag, options), (error) => error === failure);
    assert.equal(pushes, 1);
  }
  failure = unknownBlob;
  pushes = 0;
  await assert.rejects(
    pushPublicationImage(id, repository, tag, {
      ...options,
      wait: async () => {
        currentId = `sha256:${'c'.repeat(64)}`;
      },
    }),
    /tag changed/,
  );
  assert.equal(pushes, 1);
  currentId = id;
  failure = undefined;
  pushes = 1;
  receipt = `${repository}@sha256:${'d'.repeat(64)}`;
  await assert.rejects(pushPublicationImage(id, repository, tag, options), /receipt disagrees/);
});

test('real subprocesses support captured or inherited output while preserving failures', () => {
  assert.equal(
    runPublicationCommand(process.execPath, ['-e', 'console.log("  captured receipt  ")']),
    'captured receipt',
  );
  assert.equal(runPublicationCommand(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'inherit' }), '');
  assert.throws(() => runPublicationCommand(process.execPath, ['-e', 'process.exit(7)'], { stdio: 'inherit' }), {
    status: 7,
  });
});

test('publication refuses branch/event confusion and command-shaped dispatch inputs before Docker access', () => {
  assert.equal(publicationInputs(env).namespace, 'ghcr.io/owner/repo-studio-server');
  for (const GITHUB_EVENT_NAME of ['push', 'schedule'])
    assert.equal(publicationInputs({ ...env, GITHUB_EVENT_NAME }).sourceSha, env.GITHUB_SHA);
  for (const change of [
    { GITHUB_REF: 'refs/heads/staging' },
    { GITHUB_EVENT_NAME: 'pull_request' },
    { ACTOR_IMAGE_ID: 'sha256:abc; echo injected' },
    { ACTOR_ARCHIVE_SHA256: '../archive' },
    { MINIO_ARCHIVE_SHA256: 'latest' },
    { JANITOR_IMAGE_ID: 'latest' },
    { JANITOR_ARCHIVE_SHA256: '' },
    { GITHUB_REPOSITORY: 'other/repo/path' },
    { GITHUB_RUN_ID: '1;id' },
  ])
    assert.throws(() => publicationInputs({ ...env, ...change }));
});

test('actual archive bytes are checked, including post-admission mutation and non-file input', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-publish-archive-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'image.tar');
  const bytes = Buffer.from('reviewed archive fixture');
  const hash = createHash('sha256').update(bytes).digest('hex');
  await fs.writeFile(file, bytes);
  await verifyPublicationArchive(file, hash);
  await fs.appendFile(file, 'changed');
  await assert.rejects(verifyPublicationArchive(file, hash), /reviewed bytes/);
  await assert.rejects(verifyPublicationArchive(directory, hash), /regular file/);
});

test('a pristine runner can publish, while retained output blocks a second attempt', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-publish-output-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const output = await preparePublicationOutput(root);
  const receipt = path.join(output, 'publication.json');
  await fs.writeFile(receipt, 'retained receipt');
  await assert.rejects(preparePublicationOutput(root), { code: 'EEXIST' });
  assert.equal(await fs.readFile(receipt, 'utf8'), 'retained receipt');
});
