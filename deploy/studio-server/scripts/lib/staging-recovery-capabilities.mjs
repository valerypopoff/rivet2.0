import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { runManagedGateCommand } from './managed-gate-command.mjs';
import { privateCloudEvidence } from './private-cloud-evidence.mjs';
import { stagingAccessToken } from './reusable-staging-cloud.mjs';

/** Startup admission, before a qualification can consume its one dispatch. */
export async function verifyStagingRecoveryCapabilities({ api, settings, directory = '/recovery', evidence }) {
  assert.ok(settings.retainedApplication && settings.evidenceBucket);
  for (const [binary, args] of [
    ['helm', ['version', '--short']],
    ['kubectl', ['version', '--client', '-o', 'json']],
  ])
    await runManagedGateCommand(binary, args, { capture: true, timeoutMs: 5000, maxOutputBytes: 65536 });
  const scratch = await fs.mkdtemp(`${directory}/startup-`);
  try {
    await fs.writeFile(`${scratch}/probe`, 'owned scratch', { flag: 'wx', mode: 0o600 });
  } finally {
    await fs.unlink(`${scratch}/probe`).catch(() => {});
    await fs.rmdir(scratch);
  }
  // The same namespaced role is administrator-bound in the runner and then
  // identity-checked when binding the newly created application namespace.
  // Checking a not-yet-created namespace here would deadlock first bootstrap.
  const target = settings.runnerNamespace;
  for (const [namespace, group, resource, verb, subresource] of [
    [settings.runnerNamespace, 'batch', 'jobs', 'delete'],
    [settings.controlNamespace, '', 'configmaps', 'update'],
    [target, '', 'secrets', 'create'],
    [target, '', 'secrets', 'update'],
    [target, '', 'configmaps', 'patch'],
    [target, 'apps', 'statefulsets', 'patch'],
    [target, 'apps', 'deployments', 'patch'],
    [target, 'policy', 'poddisruptionbudgets', 'delete'],
    [target, '', 'pods', 'create', 'exec'],
  ]) {
    const result = await api.json('POST', '/apis/authorization.k8s.io/v1/selfsubjectaccessreviews', {
      apiVersion: 'authorization.k8s.io/v1',
      kind: 'SelfSubjectAccessReview',
      spec: { resourceAttributes: { namespace, group, resource, verb, ...(subresource ? { subresource } : {}) } },
    });
    assert.equal(
      result.status?.allowed,
      true,
      `Recovery grant missing: ${verb} ${group}/${resource}${subresource ? '/' + subresource : ''}`,
    );
  }
  // GET 200/404 proves the exact existing journal permission. No bucket-wide
  // policy inspection or write/delete grant is requested by the janitor.
  await (
    evidence ??
    privateCloudEvidence({
      bucket: settings.evidenceBucket,
      prefix: 'qualification',
      requestTimeoutMs: 15000,
      token: (timeoutMs, signal) => stagingAccessToken(fetch, { timeoutMs, signal }),
    })
  ).lockMetadata();
  return { contract: settings.recoveryContract };
}
