import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {
  managedGateSignal,
  runManagedGateCommand,
} from '../../deploy/studio-server/scripts/lib/managed-gate-command.mjs';
import { pollStagingReadiness } from '../../deploy/studio-server/scripts/lib/staging-readiness-poll.mjs';

export const browserCiEndpoint = 'ws://127.0.0.1:3100/';

/** The same pinned browser preparation/owned cleanup for HA and diagnostics. */
export async function manageCiBrowser(
  mode,
  { env = process.env, command = runManagedGateCommand, append = fs.appendFile } = {},
) {
  const owner = env.EXPECTED_OWNER;
  assert.match(owner, /^[1-9][0-9]*-[1-9][0-9]*-(ha-(upgrade|lostAcknowledgement|leaseLoss)|focused-browser)$/);
  if (mode === 'stop') {
    assert.match(env.CONTAINER_ID, /^[a-f0-9]{64}$/);
    const current = JSON.parse(
      (await command('docker', ['inspect', '--format', '{{json .}}', env.CONTAINER_ID], { capture: true })).stdout,
    );
    assert.equal(current.Id, env.CONTAINER_ID);
    assert.equal(current.Config.Labels?.['rivet.ci.browser'], owner);
    await command('docker', ['rm', '-f', env.CONTAINER_ID]);
    const absent = await command('docker', ['inspect', env.CONTAINER_ID], { capture: true, allowFailure: true });
    assert.ok(
      absent.exitCode && /No such (object|container)/i.test(absent.stderr),
      'Browser runtime removal is unconfirmed',
    );
    return;
  }
  assert.equal(mode, 'start');
  assert.match(env.RIVET_CI_BROWSER_IMAGE, /^mcr\.microsoft\.com\/playwright:v1\.62\.1-noble@sha256:[a-f0-9]{64}$/);
  const created = await command(
    'docker',
    [
      'create',
      '--pull=never',
      '--init',
      '--ipc=host',
      '--publish',
      '127.0.0.1:3100:3100',
      '--label',
      `rivet.ci.browser=${owner}`,
      '--mount',
      `type=bind,source=${env.GITHUB_WORKSPACE},target=/workspace,readonly`,
      '--workdir',
      '/workspace',
      '--env',
      'PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1',
      env.RIVET_CI_BROWSER_IMAGE,
      'node',
      '.yarn/releases/yarn-4.17.1.cjs',
      'workspace',
      '@valerypopoff/rivet-studio-server-web',
      'exec',
      'playwright',
      'run-server',
      '--host',
      '0.0.0.0',
      '--port',
      '3100',
    ],
    { capture: true },
  );
  const id = created.stdout.trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  await append(env.GITHUB_OUTPUT, `container_id=${id}\n`); // Before start; the always-run cleanup owns this exact ID.
  await command('docker', ['start', id], { capture: true });
  await pollStagingReadiness(
    async () => {
      const state = await command('docker', ['inspect', '--format', '{{.State.Running}}', id], { capture: true });
      assert.equal(state.stdout.trim(), 'true', 'Prepared browser exited before readiness');
      return (await command('docker', ['logs', id], { capture: true })).stdout.includes(
        'Listening on ws://0.0.0.0:3100/',
      );
    },
    {
      timeoutMs: 30000,
      intervalMs: 1000,
      signal: managedGateSignal(),
      timeoutMessage: 'Prepared browser readiness expired',
    },
  );
}

/** Fail before the suite if a lockfile upgrade no longer matches the CI image.
 * Never download a replacement browser or silently fall back to a host binary. */
export async function verifyBrowserEnvironment({ expectedVersion, actualVersion, endpoint, chromium }) {
  if (!/^\d+\.\d+\.\d+$/.test(expectedVersion ?? '') || actualVersion !== expectedVersion)
    throw Error('Playwright package/image version mismatch; update and verify the pinned CI image together.');
  if (endpoint !== browserCiEndpoint) throw Error('Browser setup must use the exact loopback CI endpoint.');
  const browser = await chromium.connect(endpoint, { timeout: 15_000, exposeNetwork: '<loopback>' });
  try {
    const context = await browser.newContext({ offline: true });
    const page = await context.newPage();
    await page.setContent('<main>Rivet browser environment ready</main>', { timeout: 10_000 });
    if ((await page.locator('main').innerText({ timeout: 10_000 })) !== 'Rivet browser environment ready')
      throw Error('The preinstalled browser did not render the smoke page.');
    return { playwright: actualVersion, chromium: browser.version(), passed: true };
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[2]) {
      await manageCiBrowser(process.argv[2]);
      if (process.argv[2] === 'stop') process.exit(0);
    }
    const require = createRequire(new URL('../../packages/studio-server-web/package.json', import.meta.url));
    console.log(
      JSON.stringify(
        await verifyBrowserEnvironment({
          expectedVersion: process.env.RIVET_CI_PLAYWRIGHT_VERSION,
          actualVersion: require('@playwright/test/package.json').version,
          endpoint: process.env.PW_TEST_CONNECT_WS_ENDPOINT,
          chromium: require('@playwright/test').chromium,
        }),
      ),
    );
  } catch (error) {
    console.error(`[browser-setup] ${error.message}`);
    process.exitCode = 1;
  }
}
