import assert from 'node:assert/strict';
import test from 'node:test';
import { assertCiKubernetesToolchain, CI_KIND_NODE_IMAGE } from './lib/ci-kubernetes-toolchain.mjs';

test('the pinned Kind image and local/actor clients use supported Kubernetes skew', () => {
  const local = { kind: 'v0.33.0', server: 'v1.36.4', client: 'v1.36.6', helm: 'v3.22.1' };
  assert.equal(assertCiKubernetesToolchain(local).nodeImage, CI_KIND_NODE_IMAGE);
  assertCiKubernetesToolchain({
    ...local,
    actor: true,
    client: 'v1.36.6+rivet.go1.27.4',
    helm: 'v3.22.1+rivet.go1.27.4',
  });
  for (const change of [
    { server: 'v1.32.2' },
    { server: 'v1.36.5' },
    { kind: 'v0.27.0' },
    { client: 'v1.38.0' },
    { helm: 'v4.0.0' },
    { server: 'malformed' },
    { actor: true },
  ])
    assert.throws(() => assertCiKubernetesToolchain({ ...local, ...change }));
});
