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
function reportFailure(method, error) {
  // This fixture owns only synthetic credentials/data. Preserve the native call
  // before the production safety hold catches it, with bounded diagnostic text.
  console.error(
    JSON.stringify({
      method,
      name: error.name,
      message: String(error.message).slice(0, 8192),
      stack: String(error.stack).slice(0, 16384),
    }),
  );
}
for (;;) {
  const result = await stagingJanitorPass({
    api,
    settings,
    owner,
    wait,
    cloud: { project: async () => {} },
    capabilities,
    recoveryOptions: {
      createContext: async (state, cleanupOwner, options) => {
        let context;
        try {
          context = new KindRecoveryContext(state, cleanupOwner, options);
        } catch (error) {
          reportFailure('constructor', error);
          throw error;
        }
        for (const method of [
          'initialize',
          'reconcileInstallation',
          'readRetainedHelmRelease',
          'retainedSecrets',
          'loadWorkflowKey',
          'verifyRetainedInstallation',
          'verifyProtectedProxyAvailability',
          'idleRetainedExecutionProfile',
          'apply',
          'readyPublic',
          'releaseStoreProtection',
          'close',
        ]) {
          const call = context[method].bind(context);
          context[method] = async (...args) => {
            try {
              return await call(...args);
            } catch (error) {
              reportFailure(method, error);
              throw error;
            }
          };
        }
        return context.initialize();
      },
    },
  });
  if (result.length) console.log(JSON.stringify(result));
  await new Promise((r) => setTimeout(r, 15000));
}
