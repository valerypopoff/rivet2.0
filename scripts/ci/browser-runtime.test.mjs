import assert from 'node:assert/strict';
import test from 'node:test';
import { manageCiBrowser } from './verify-browser-environment.mjs';
import { prepareHaBrowserRuntime } from './ha-browser-runtime.mjs';

test('HA browser preparation builds only Core CommonJS before checking the actual probe dependencies', async () => {
  const calls = [];
  const rootDir = process.cwd();
  const result = await prepareHaBrowserRuntime({
    rootDir,
    command: async (bin, args, options) => {
      assert.equal(bin, process.execPath);
      assert.equal(options.cwd, rootDir);
      assert.ok(options.signal instanceof AbortSignal);
      calls.push(args.slice(1));
    },
    load: (directory) => {
      assert.equal(directory, rootDir);
      assert.deepEqual(calls, [['workspace', '@valerypopoff/rivet2-core', 'run', 'build:cjs']]);
      return { playwrightVersion: '1.62.1' };
    },
  });
  assert.deepEqual(result, { core: true, playwright: '1.62.1' });
});

test('failed or cancelled HA dependency builds cannot admit the browser probe', async () => {
  const failure = Error('Core build failed');
  let loaded = false;
  await assert.rejects(
    prepareHaBrowserRuntime({
      command: async () => {
        throw failure;
      },
      load: () => {
        loaded = true;
      },
    }),
    (error) => error === failure,
  );
  const controller = new AbortController();
  controller.abort(failure);
  await assert.rejects(
    prepareHaBrowserRuntime({
      signal: controller.signal,
      command: async () => {
        throw Error('Cancelled preparation started a build');
      },
      load: () => {
        loaded = true;
      },
    }),
    (error) => error === failure,
  );
  const duringBuild = new AbortController();
  await assert.rejects(
    prepareHaBrowserRuntime({
      signal: duringBuild.signal,
      command: async () => duringBuild.abort(failure),
      load: () => {
        loaded = true;
      },
    }),
    (error) => error === failure,
  );
  assert.equal(loaded, false);
});

test('browser runtime records ownership before start and cleanup removes only that exact container', async () => {
  const id = 'a'.repeat(64);
  const env = {
    EXPECTED_OWNER: '123-1-focused-browser',
    GITHUB_WORKSPACE: '/fixture',
    GITHUB_OUTPUT: '/outputs',
    RIVET_CI_BROWSER_IMAGE: 'mcr.microsoft.com/playwright:v1.62.1-noble@sha256:' + 'b'.repeat(64),
    CONTAINER_ID: id,
  };
  const calls = [];
  const command = async (bin, args) => {
    assert.equal(bin, 'docker');
    calls.push(args);
    if (args[0] === 'create') return { stdout: id };
    if (args[0] === 'logs') return { stdout: 'Listening on ws://0.0.0.0:3100/' };
    if (args.includes('{{.State.Running}}')) return { stdout: 'true' };
    if (args.includes('{{json .}}'))
      return { stdout: JSON.stringify({ Id: id, Config: { Labels: { 'rivet.ci.browser': env.EXPECTED_OWNER } } }) };
    if (args[0] === 'inspect') return { exitCode: 1, stderr: 'Error: No such object: ' + id };
    return { stdout: '' };
  };
  await manageCiBrowser('start', {
    env,
    command,
    append: async (file, text) => {
      assert.equal(file, env.GITHUB_OUTPUT);
      assert.equal(text, `container_id=${id}\n`);
      assert.equal(calls.at(-1)[0], 'create');
      calls.push(['receipt']);
    },
  });
  assert.equal(calls[2][0], 'start');
  await manageCiBrowser('stop', { env, command });
  assert.deepEqual(calls.at(-2), ['rm', '-f', id]);
  assert.deepEqual(calls.at(-1), ['inspect', id]);
  const wrong = async (bin, args) => {
    assert.equal(args[0], 'inspect', 'An unverified container must never be removed');
    return { stdout: JSON.stringify({ Id: id, Config: { Labels: { 'rivet.ci.browser': 'another-owner' } } }) };
  };
  await assert.rejects(manageCiBrowser('stop', { env, command: wrong }));
  let recorded = false;
  await assert.rejects(
    manageCiBrowser('start', {
      env,
      append: async () => {
        recorded = true;
      },
      command: async (bin, args) => {
        if (args[0] === 'start') {
          assert.ok(recorded);
          throw Error('start acknowledgement lost');
        }
        return command(bin, args);
      },
    }),
    /acknowledgement lost/,
  );
});
