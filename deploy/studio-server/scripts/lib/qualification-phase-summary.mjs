import { publicProviderFailure } from './provider-progress.mjs';

// The private journal remains authoritative. Only allowlisted facts enter Actions output.
const phases = {
  armExpiry: 'Arm expiry and cleanup safeguards',
  prepare: 'Prepare the staging installation',
  upgrade: 'Upgrade and verify protected traffic',
  autoscaling: 'Separate autoscaling test',
  settle: 'Stop writers and settle accepted work',
  cleanup: 'Run staging cleanup',
  verifyCleanup: 'Verify cleanup and retained staging state',
};

export function qualificationPhaseSummary(state, operation, firstFailure) {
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
  const facts = publicProviderFailure(firstFailure);
  const phase =
    typeof firstFailure?.phase === 'string' && Object.hasOwn(phases, firstFailure.phase)
      ? firstFailure.phase
      : undefined;
  const at = Date.parse(firstFailure?.at);
  return [
    '### Staging provider phases',
    '| Phase | Result | Where to look in private hosted evidence |',
    '| --- | --- | --- |',
    ...rows,
    '',
    ...(facts
      ? [
          `First observed failure${phase ? ' in ' + phase : ''}${Number.isFinite(at) ? ' at ' + new Date(at).toISOString() : ''}: ${[
            facts.check ?? `last reported step: ${facts.step}`,
            facts.reason,
            facts.expected !== undefined && `${facts.expected} expected`,
            facts.visible !== undefined && `${facts.visible} visible`,
          ]
            .filter(Boolean)
            .join(', ')}.`,
          '',
        ]
      : []),
    ...(operation.retainedApplication ? [`Retained staging state: **${disposition}**.`] : []),
    ...(/^rivet-q-[1-9][0-9]*-[1-9][0-9]*$/.test(operation.operationId)
      ? [`Private evidence: \`qualification/${operation.operationId}/\` (phase journals and provider diagnostics).`]
      : []),
    'Quarantine preserves failed evidence. Only a successful qualification and verified cleanup permit publication.',
    '',
  ].join('\n');
}
