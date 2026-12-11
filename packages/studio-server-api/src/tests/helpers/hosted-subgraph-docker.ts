import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const label = 'rivet.test.hosted-subgraph';
const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8', timeout: 120_000, windowsHide: true }).trim();

// A fresh owner per test also covers a Docker launch that created a container
// but never returned its ID. Never select by image, name prefix or port.
export function removeHostedStores(owner: string) {
  assert.match(owner, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
  const list = () => docker('ps', '-aq', '--no-trunc', '--filter', `label=${label}=${owner}`);
  const ids = list().split(/\s+/).filter(Boolean);
  if (!ids.length) return;
  for (const id of ids) assert.match(id, /^[a-f0-9]{64}$/);
  try {
    docker('rm', '--force', '--volumes', ...ids);
  } catch (error) {
    // An exiting container can auto-remove itself between list and rm.
    if (list()) throw error;
    return;
  }
  assert.equal(list(), '', 'Hosted test containers survived teardown');
}

export function createHostedStores() {
  const owner = randomUUID();
  const directory = process.env.RIVET_PLAYWRIGHT_HOSTED_STORES;
  const marker = directory && path.join(directory, owner);
  if (marker) writeFileSync(marker, '', { flag: 'wx' });
  return {
    launch(port: number, dataPath: string, ...args: string[]) {
      const id = docker(
        'run',
        '--detach',
        '--rm',
        '--label',
        `${label}=${owner}`,
        '--name',
        `rivet-hosted-subgraph-${randomUUID()}`,
        '--tmpfs',
        dataPath,
        '-p',
        `127.0.0.1::${port}`,
        ...args,
      );
      assert.match(id, /^[a-f0-9]{64}$/);
      const [container] = JSON.parse(docker('inspect', id));
      assert.equal(container.HostConfig.Tmpfs[dataPath] !== undefined, true);
      assert.ok(!container.Mounts.some((mount: { Type: string }) => mount.Type === 'volume'));
      return Number(container.NetworkSettings.Ports[`${port}/tcp`][0].HostPort);
    },
    close() {
      removeHostedStores(owner);
      if (marker) unlinkSync(marker);
    },
  };
}
