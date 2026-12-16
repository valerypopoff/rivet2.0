import assert from 'node:assert/strict';

// Keep the installed reader and its schema window until Helm has a ready
// replacement. A Job gives the extra pod an independent owner and a deadline
// even if the runner disappears. The StatefulSet always owns ordinal zero.
function editorJob(backend, minutes) {
  const { name, namespace } = backend.metadata;
  const { replicas, serviceName, template } = backend.spec;
  const pod = structuredClone(template);
  const { spec } = pod;
  const [container] = spec.containers;
  assert.ok(
    replicas === 1 && spec.containers.length === 1 && container.name === 'backend' && container.readinessProbe,
    'Expected one supervised control backend',
  );
  const env = Object.fromEntries(container.env.map((entry) => [entry.name, entry.value]));
  assert.ok(
    env.RIVET_HA_CONTROL_PLANE_MODE === 'singleton' &&
      env.RIVET_HA_DEPLOYMENT === '1' &&
      env.RIVET_HA_MAINTENANCE === '0' &&
      env.RIVET_HA_BACKEND_NAME === name &&
      env.RIVET_HA_PEER_LIMIT >= 2 &&
      env.RIVET_HA_PROTOCOL === '1',
    'Expected a singleton with a spare HA ordinal',
  );

  // Peer and executor-owner URLs use the headless Service, not the random
  // Job pod name. Keep the normal Service labels and readiness probes.
  spec.hostname = name + '-1';
  spec.subdomain = serviceName;
  spec.restartPolicy = 'Never';
  const overrides = {
    RIVET_POD_NAME: spec.hostname,
    RIVET_RUNNER_SLOT_ID: spec.hostname,
    RIVET_MANAGED_MAINTENANCE_ENABLED: 'false',
    RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED: 'false',
    RIVET_REFERENCE_RECOVERY_ENABLED: '0',
  };
  for (const key of Object.keys(overrides)) assert.ok(Object.hasOwn(env, key), `Missing backend setting ${key}`);
  container.env = container.env.map((entry) =>
    Object.hasOwn(overrides, entry.name) ? { name: entry.name, value: overrides[entry.name] } : entry,
  );
  // Match the chart's project bundle scratch limit. Only the regular
  // backend may mount the installation's maintenance disk.
  spec.volumes = spec.volumes.map((volume) =>
    volume.name === 'maintenance' ? { name: volume.name, emptyDir: { sizeLimit: '3Gi' } } : volume,
  );
  assert.ok(!spec.volumes.some((volume) => volume.persistentVolumeClaim), 'Expected disposable editor storage');
  return {
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: { namespace, name: name + '-editor' },
    spec: {
      backoffLimit: 0,
      activeDeadlineSeconds: (2 * minutes + 15) * 60,
      ttlSecondsAfterFinished: 300,
      template: pod,
    },
  };
}

export async function withEditor({ command, context, namespace, release, minutes }, replace) {
  const scope = ['--context', context, '-n', namespace];
  const kubectl = (args, options) => command('kubectl', [...scope, ...args], { background: true, ...options });
  const selector = `app.kubernetes.io/instance=${release},app.kubernetes.io/component=backend`;
  const { items } = JSON.parse(await kubectl(['get', 'statefulsets', '-l', selector, '-o', 'json']));
  assert.equal(items.length, 1, 'Expected one installed backend StatefulSet');
  const [backend] = items;
  const job = editorJob(backend, minutes);
  const resource = 'job/' + job.metadata.name;
  // Create, never adopt or delete another run's helper.
  await kubectl(['create', '-f', '-'], { input: JSON.stringify(job), quiet: true });
  let failure;
  try {
    await kubectl(['wait', resource, '--for=jsonpath={.status.ready}=1', '--timeout=5m'], { timeout: 310_000 });
    console.log('Temporary editor backend ready.');
    await replace();
  } catch (error) {
    failure = error;
  }
  try {
    // A terminating pod can still report Ready after leaving the Service.
    // Inspect the same object that satisfied the wait, including after rollback.
    const primary = 'pod/' + backend.metadata.name + '-0';
    const deleting = await kubectl(
      ['wait', primary, '--for=condition=Ready', '--timeout=3m', '-o', 'jsonpath={.metadata.deletionTimestamp}'],
      { timeout: 190_000 },
    );
    assert.ok(!deleting, 'Primary backend is terminating. Leaving the temporary editor backend in place.');
    await kubectl(['delete', resource, '--cascade=foreground', '--wait=true', '--timeout=3m'], { timeout: 190_000 });
  } catch (error) {
    if (!failure) throw error;
    throw new AggregateError([failure, error], `${failure.message}. Editor handoff cleanup failed: ${error.message}`);
  }
  if (failure) throw failure;
}
