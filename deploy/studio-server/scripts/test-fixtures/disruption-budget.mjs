export function observeBudget(pdb, allPods) {
  const pods = allPods.filter((pod) =>
    Object.entries(pdb.spec.selector.matchLabels).every(([key, value]) => pod.metadata.labels?.[key] === value),
  );
  const healthy = pods.filter((pod) =>
    pod.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True'),
  ).length;
  const required = pdb.spec.minAvailable ?? pods.length - pdb.spec.maxUnavailable;
  pdb.status = {
    observedGeneration: pdb.metadata.generation,
    expectedPods: pods.length,
    currentHealthy: healthy,
    desiredHealthy: required,
    disruptionsAllowed: Math.max(0, healthy - required),
  };
  return pdb;
}

export function helmBudgetMetadata(current, prior, release, namespace) {
  current.metadata.annotations = {
    ...prior?.metadata.annotations,
    ...current.metadata.annotations,
    'meta.helm.sh/release-name': release,
    'meta.helm.sh/release-namespace': namespace,
  };
}
export function patchBudget(pdb, patch) {
  if (patch[2].path !== '/spec/maxUnavailable' || patch[3].path !== '/metadata/annotations/rivet.io~1backend-upgrade')
    throw Error('Unsupported fixture disruption budget patch');
  pdb.spec.maxUnavailable = patch[2].value;
  if (patch[3].op === 'remove') delete pdb.metadata.annotations['rivet.io/backend-upgrade'];
  else pdb.metadata.annotations['rivet.io/backend-upgrade'] = patch[3].value;
}
