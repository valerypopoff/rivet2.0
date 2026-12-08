import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import {
  stagingJanitorPass,
  createKubernetesTransport,
  RetainedStagingRecoveryContext,
  verifyStagingRecoveryCapabilities,
} from '/qualification/janitor.mjs';

// Only the external GKE frontend is substituted. Owner CAS, Kubernetes exec,
// original Helm read/write, process retirement and terminal receipts are real.
const settings = JSON.parse(await fs.readFile('/qualification/settings.json', 'utf8'));
const WebSocketClass = createRequire('/app/packages/studio-server-api/package.json')('ws');
const api = createKubernetesTransport({ origin: settings.clusterServer, WebSocketClass });
const owner = { namespace: settings.controlNamespace, name: process.env.POD_NAME, uid: process.env.POD_UID };
const capabilities = await verifyStagingRecoveryCapabilities({
  api,
  settings,
  evidence: { lockMetadata: async () => null },
});
class KindRecoveryContext extends RetainedStagingRecoveryContext {
  constructor(...args) {
    super(...args);
    this.config.baseUrl = `http://rivet-qualification-proxy.${this.config.namespace}.svc.cluster.local`;
  }
  async verifyProtectedProxyAvailability() {
    await this.assertProofContext();
    const pods = (await this.pods()).filter((p) => !p.metadata.ownerReferences?.some((r) => r.kind === 'Job'));
    assert.ok(pods.length >= 5);
    assert.ok(
      pods.every(
        (p) =>
          !p.metadata.deletionTimestamp && p.status.conditions.some((c) => c.type === 'Ready' && c.status === 'True'),
      ),
    );
    const value = await this.requestWorkflow(this.config.baseUrl, '/api/config');
    assert.ok(value && typeof value === 'object');
  }
  async readyPublic() {
    await this.loadWorkflowKey();
    await this.verifyProtectedProxyAvailability();
  }
}
const wait = async (_label, check) => {
  const end = Date.now() + 60000;
  for (;;) {
    assert.ok(Date.now() < end);
    const result = await check();
    if (result) return result;
    await new Promise((r) => setTimeout(r, 500));
  }
};
for (;;) {
  const result = await stagingJanitorPass({
    api,
    settings,
    owner,
    wait,
    cloud: { project: async () => {} },
    capabilities,
    recoveryOptions: {
      createContext: (state, cleanupOwner, options) =>
        new KindRecoveryContext(state, cleanupOwner, options).initialize(),
    },
  });
  if (result.length) console.log(JSON.stringify(result));
  await new Promise((r) => setTimeout(r, 15000));
}
