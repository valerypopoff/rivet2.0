// The private journal remains authoritative. Only fixed labels enter Actions output.
const phases = {
  armExpiry: 'Arm expiry and cleanup safeguards',
  prepare: 'Prepare the staging installation',
  upgrade: 'Upgrade and verify protected traffic',
  autoscaling: 'Separate autoscaling test',
  settle: 'Stop writers and settle accepted work',
  cleanup: 'Run staging cleanup',
  verifyCleanup: 'Verify cleanup and retained staging state',
};

export function qualificationPhaseSummary(state, operation) {
  const rows = Object.entries(phases).map(([key, label]) => {
    const value = state?.phaseResults?.[key];
    const result = ['passed', 'failed', 'blocked before dispatch'].includes(value)
      ? value
      : value === 'in progress'
        ? 'started; result unconfirmed'
        : key === 'autoscaling' && (operation.qualification?.tier === 'focused' || operation.sizingRequests)
          ? 'not separately scheduled'
          : 'not observed';
    const evidence =
      value === 'passed'
        ? `\`${key}-receipt.json\``
        : value === 'failed' || value === 'in progress'
          ? `\`phase-${key}-diagnostic-*.json\`${key === 'upgrade' ? ', actor traffic evidence if captured' : ''}`
          : '—';
    return `| ${label} | ${result} | ${evidence} |`;
  });
  const retained = state?.retainedDisposition;
  const disposition = ['idle', 'quarantined', 'not-acquired'].includes(retained) ? retained : 'unconfirmed';
  return [
    '### Staging provider phases',
    '| Phase | Result | Where to look in private hosted evidence |',
    '| --- | --- | --- |',
    ...rows,
    '',
    ...(operation.retainedApplication ? [`Retained staging state: **${disposition}**.`] : []),
    ...(/^rivet-q-[1-9][0-9]*-[1-9][0-9]*$/.test(operation.operationId)
      ? [`Private evidence: \`qualification/${operation.operationId}/\` (phase journals and provider diagnostics).`]
      : []),
    'Quarantine preserves failed evidence. Only a successful qualification and verified cleanup permit publication.',
    '',
  ].join('\n');
}
