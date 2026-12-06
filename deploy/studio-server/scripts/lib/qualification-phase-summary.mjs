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

const continuityLabels = {
  'caller-response': 'Complete caller responses',
  'request-timing': 'Handoff request timing',
  'five-minute-deadline': 'Separate five-minute deadline',
  'recording-verification': 'Durable recordings',
  'proxy-retirement-overlap': 'Requests span the original proxy retirement',
  'clean-idle': 'Clean return to idle',
};

export function blockingObservationResults(state, firstFailure, operation) {
  const facts = publicProviderFailure(firstFailure);
  return Object.fromEntries(
    Object.keys(continuityLabels).map((check) => {
      if (check === 'clean-idle') {
        if (!operation.retainedApplication) return [check, 'not required'];
        if (['cleanup', 'verifyCleanup'].includes(state?.cleanupFailedPhase)) return [check, 'failed'];
        if (state?.phaseResults?.verifyCleanup === 'passed' && state?.retainedDisposition === 'idle')
          return [check, 'passed'];
        return [check, state?.retainedDisposition === 'quarantined' ? 'quarantined' : 'unconfirmed'];
      }
      const result =
        state?.continuityChecks?.[check] ??
        (facts?.transportChecksPassed && ['caller-response', 'request-timing', 'five-minute-deadline'].includes(check)
          ? 'passed'
          : undefined);
      return [
        check,
        facts?.check === check
          ? 'failed'
          : ['passed', 'failed', 'not required'].includes(result)
            ? result
            : 'unconfirmed',
      ];
    }),
  );
}

export function qualificationPhaseSummary(state, operation, firstFailure, failureReceipt) {
  firstFailure ??= state?.firstFailure;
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
  const durationMs = Date.parse(state?.finishedAt) - Date.parse(state?.startedAt);
  return [
    '### Staging provider phases',
    ...(Number.isFinite(durationMs) && durationMs >= 0
      ? [`Staging qualification elapsed: ${Math.round(durationMs / 1000)} s.`, '']
      : []),
    '| Phase | Result | Where to look in private hosted evidence |',
    '| --- | --- | --- |',
    ...rows,
    '',
    ...(operation.qualification?.tier === 'focused' && operation.requestContinuityProfile
      ? [
          '| Blocking observation | Result |',
          '| --- | --- |',
          ...Object.entries(blockingObservationResults(state, firstFailure, operation)).map(
            ([check, result]) => `| ${continuityLabels[check]} | ${result} |`,
          ),
          '',
        ]
      : []),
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
    ...(failureReceipt
      ? [
          `Coordinator failed during **${failureReceipt.step}**. Publication is blocked.`,
          failureReceipt.archived
            ? 'Private failure report: `recovery-report.json` in the original evidence prefix.'
            : failureReceipt.local
              ? 'Private failure report: saved on the runner. Archival is unconfirmed.'
              : 'No failure report was confirmed. Inspect the original private journal.',
          '',
        ]
      : []),
    'Quarantine preserves failed evidence. Only a successful qualification and verified cleanup permit publication.',
    '',
  ].join('\n');
}
