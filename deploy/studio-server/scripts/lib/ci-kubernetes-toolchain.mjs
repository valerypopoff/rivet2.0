import assert from 'node:assert/strict';

// Kind's release publishes this digest for both supported host architectures.
// https://github.com/kubernetes-sigs/kind/releases/tag/v0.33.0
export const CI_KIND_VERSION = 'v0.33.0';
export const CI_KIND_NODE_IMAGE =
  'kindest/node:v1.36.4@sha256:099e049362a1526b2db71494e1947aae99bd16290d7c895f2b7ea312e3cbfaed';

const version = (value) => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+][\w.-]+)?$/.exec(value ?? '');
  assert.ok(match, 'Invalid Kubernetes/tool version');
  return match.slice(1).map(Number);
};

export function assertCiKubernetesToolchain({ kind, server, client, helm, actor = false }) {
  assert.equal(kind, CI_KIND_VERSION, 'Unreviewed Kind version');
  const [serverMajor, serverMinor] = version(server);
  const [clientMajor, clientMinor] = version(client);
  assert.equal(serverMajor, 1);
  assert.equal(clientMajor, serverMajor);
  assert.ok(Math.abs(serverMinor - clientMinor) <= 1, 'Unsupported kubectl/API-server version skew');
  assert.equal(serverMinor, 36, 'The CI node image and API server differ');
  assert.equal(server, 'v1.36.4', 'The API server differs from the pinned Kind node image');
  if (actor) {
    assert.equal(client, 'v1.36.6+rivet.go1.27.4', 'Actor kubectl build differs');
    assert.equal(helm, 'v3.22.1+rivet.go1.27.4', 'Actor Helm build differs');
  } else {
    assert.equal(clientMinor, 36);
    assert.ok(['v3.20.1', 'v3.22.1'].includes(helm), 'Unreviewed local Helm build');
  }
  return { kind, nodeImage: CI_KIND_NODE_IMAGE, server, client, helm, actor };
}
