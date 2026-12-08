import { pollStagingReadiness } from './staging-readiness-poll.mjs';

/** Read-only health shared by hosted preparation and operation admission. A
 * started Pod alone does not prove the new cleanup program has run. */
export async function observeStagingJanitor(read, settings, driverDigest, now = Date.now) {
  const object = await read('configmaps', 'rivet-qualification-janitor-health');
  const health = JSON.parse(object?.data?.health ?? '{}');
  const fresh = () => {
    const age = now() - health.observedAt;
    return Number.isFinite(health.observedAt) && age >= 0 && age < 60000;
  };
  if (
    health.clusterUid !== settings.clusterUid ||
    health.driverDigest !== driverDigest ||
    (settings.recoveryContract && health.recoveryContract !== settings.recoveryContract) ||
    !fresh() ||
    typeof health.podUid !== 'string' ||
    !health.podUid ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(health.podName ?? '')
  )
    return;
  const pod = await read('pods', health.podName);
  if (
    pod?.metadata?.uid === health.podUid &&
    !pod.metadata.deletionTimestamp &&
    pod.status?.phase === 'Running' &&
    pod.status.conditions?.some((c) => c.type === 'Ready' && c.status === 'True') &&
    fresh()
  )
    return health;
}

export async function waitForStagingJanitor(
  read,
  settings,
  driverDigest,
  { timeoutMs = 60000, intervalMs = 1000, now = Date.now, monotonic } = {},
) {
  return pollStagingReadiness(
    (remaining) =>
      observeStagingJanitor((resource, name) => read(resource, name, remaining()), settings, driverDigest, now),
    {
      timeoutMs,
      intervalMs,
      now,
      monotonic,
      timeoutMessage: 'Independent janitor is not freshly healthy for this exact driver',
    },
  );
}
