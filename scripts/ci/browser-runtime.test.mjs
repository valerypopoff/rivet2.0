import assert from 'node:assert/strict';
import test from 'node:test';
import { manageCiBrowser } from './verify-browser-environment.mjs';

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
