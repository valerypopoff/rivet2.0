import assert from 'node:assert/strict';
import fs from 'node:fs';
import { posix } from 'node:path';
import { parseDocument } from 'yaml';

export function readWorkflowConfiguration(file) {
  const source = fs.readFileSync(file, 'utf8');
  const document = parseDocument(source, { prettyErrors: true, strict: true });
  if (document.errors.length > 0) {
    throw new Error(`${file} is not valid YAML:\n${document.errors.join('\n')}`);
  }
  return { source, workflow: document.toJS() };
}

// For the ordered path patterns used by our branch-push workflows, the last match wins.
export function selectsPushPath(workflow, file) {
  const last = workflow.on.push.paths.findLast((rule) => posix.matchesGlob(file, rule.replace(/^!/, '')));
  return last !== undefined && !last.startsWith('!');
}

const needs = (job) => [job.needs ?? []].flat();

export function assertRecoveryProofJoin({ images, publisher, finalizer, adapters }) {
  assertKubernetesAdapterPolicy(
    adapters ??
      readWorkflowConfiguration(
        new URL('../../.github/workflows/studio-server-kubernetes-adapters.yml', import.meta.url),
      ).workflow,
  );
  for (const [workflow, required] of [
    [images, ['qualification-actor', 'verify-repository', 'kubernetes-adapters', 'release-manifest']],
    [publisher, ['publish', 'admission', 'verify-repository', 'kubernetes-adapters']],
  ]) {
    const join = workflow.jobs['qualification-validation'];
    assert.deepEqual(needs(join), required);
    assert.equal(join.uses, './.github/workflows/studio-server-finalize-tooling.yml');
    assert.equal(join['continue-on-error'], undefined);
    assert.equal(
      join.if,
      "${{ !cancelled() && github.ref == 'refs/heads/main' && " +
        required.map((id) => `needs.${id}.result == 'success'`).join(' && ') +
        ' }}',
    );
    assert.equal(
      workflow.jobs['actor-recovery'],
      undefined,
      'Full actor recovery is a diagnostic, not a candidate gate',
    );
    assert.equal(
      workflow.jobs['kubernetes-adapters'].uses,
      './.github/workflows/studio-server-kubernetes-adapters.yml',
    );
    assert.deepEqual(needs(workflow.jobs['kubernetes-adapters']), ['source-contracts']);
  }
  const complete = images.jobs['release-complete'];
  assert.ok(complete, 'Main requires a terminal release check');
  assert.deepEqual(needs(complete), ['qualification-validation', 'promote-images']);
  assert.equal(
    complete.if,
    "${{ always() && github.ref == 'refs/heads/main' && !(github.event_name == 'workflow_dispatch' && inputs.run_managed_kubernetes_capacity_observe == true) }}",
  );
  assert.equal(complete['timeout-minutes'], 1);
  assert.deepEqual(complete.permissions, {});
  assert.equal(complete['continue-on-error'], undefined);
  assert.equal(complete.steps.length, 1);
  assert.equal(complete.steps[0].if, undefined);
  assert.equal(complete.steps[0]['continue-on-error'], undefined);
  assert.deepEqual(complete.steps[0].env, {
    QUALIFICATION_RESULT: '${{ needs.qualification-validation.result }}',
    PROMOTION_RESULT: '${{ needs.promote-images.result }}',
  });
  const steps = finalizer.jobs.finalize.steps;
  const verify = steps.findIndex((s) => s.name === 'Validate component integration and packaged lifecycle');
  assert.ok(verify >= 0);
  assert.equal(steps[verify].if, undefined);
  assert.equal(steps[verify]['continue-on-error'], undefined);
  assert.match(steps[verify].run, /finalize-qualification-tooling\.mjs.*integration\/integration\.json/);
  const upload = steps.findIndex(
    (s) => s.with?.name === 'qualification-tooling-validation-${{ github.run_id }}-${{ github.run_attempt }}',
  );
  assert.ok(upload > verify);
  assert.equal(steps[upload].with['if-no-files-found'], 'error');
  assert.equal(steps[upload].if, undefined);
  assert.equal(publisher.jobs.complete.if, "${{ always() && github.ref == 'refs/heads/main' }}");
  assert.equal(publisher.jobs.complete.needs, 'qualification-validation');
}

export function assertKubernetesAdapterPolicy(workflow) {
  const { select, adapters, verify } = workflow.jobs;
  assert.deepEqual(Object.keys(workflow.jobs), ['select', 'adapters', 'verify']);
  assert.equal(select.steps.at(-1).run, 'node scripts/ci/ci-change-policy.mjs');
  assert.equal(adapters.if, "${{ needs.select.outputs.scheduling == 'true' }}");
  assert.equal(adapters['continue-on-error'], undefined);
  assert.deepEqual(needs(adapters), ['select']);
  const check = adapters.steps.find((s) => s.name === 'Verify only selected real adapters and cleanup');
  assert.equal(check.if, undefined);
  assert.equal(check['continue-on-error'], undefined);
  assert.match(check.run, /--checks scheduling --output artifacts\/kubernetes-adapters/);
  assert.doesNotMatch(check.run, /--checks\s+(?:network|\$)/);
  assert.equal(verify.if, '${{ always() }}');
  assert.deepEqual(needs(verify), ['select', 'adapters']);
  assert.deepEqual(verify.steps[0].env, {
    SELECT: '${{ needs.select.result }}',
    SCHEDULING: '${{ needs.select.outputs.scheduling }}',
    RESULT: '${{ needs.adapters.result }}',
  });
  assert.equal(verify.steps[0].if, undefined);
  assert.equal(verify.steps[0]['continue-on-error'], undefined);
}

export function assertPinnedProviderHelm(workflow) {
  for (const name of ['qualified', 'deploy']) {
    const steps = workflow.jobs[name].steps;
    const pin = steps.findIndex((s) => s.run === 'corepack yarn studio-server:setup:k8s-tools --github-env');
    const auth = steps.findIndex((s) => s.uses?.startsWith('google-github-actions/auth@'));
    assert.ok(pin >= 0 && auth > pin, `${name} must select pinned Helm before cloud authentication`);
    assert.equal(steps[pin].if, undefined, 'Pinned Helm selection must not be conditional');
    assert.equal(steps[pin]['continue-on-error'], undefined, 'Pinned Helm failure must stop provider work');
    assert.equal(steps[pin]['timeout-minutes'], 2, 'Tool setup must fail before a long provider wait');
  }
}
const depends = (job, expected) => {
  assert.ok(needs(job).includes(expected), `Missing required dependency: ${expected}`);
  assert.doesNotMatch(
    String(job.if ?? ''),
    /always\(|failure\(|cancelled\(/,
    'Expensive work must require successful prerequisites',
  );
};

/** The migration fixture is stateful inside its job, but owns no other lane's
 * database or files. Keep the full fixture mandatory and parallel to that lane. */
export function assertParallelMigrationVerification(workflow) {
  const job = workflow.jobs['deployment-contracts'];
  assert.deepEqual(needs(job), ['build-studio-server']);
  assert.deepEqual(job.strategy.matrix.lane, ['managed', 'migration', 'deployment', 'gateway']);
  assert.equal(job.strategy['max-parallel'], 4);
  assert.equal(job.strategy['fail-fast'], false);
  assert.equal(job['continue-on-error'], undefined);
  const find = (name) => {
    const steps = job.steps.filter((step) => step.name === name);
    assert.equal(steps.length, 1, `${name} must occur once`);
    return steps[0];
  };
  const runtime = find('Verify compiled migration runtime');
  const migration = find('Verify VM-to-managed copy, retry, and exact readback');
  for (const step of [runtime, migration]) {
    assert.equal(step.if, "matrix.lane == 'migration'");
    assert.equal(step['continue-on-error'], undefined);
  }
  assert.equal(
    migration.run,
    'node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-api exec tsx src/tests/workflow-storage-migration-managed.integration.ts',
  );
  assert.equal(
    Object.values(workflow.jobs)
      .flatMap((job) => job.steps ?? [])
      .filter((step) => /workflow-storage-migration-managed\.integration|test:migration-managed/.test(step.run ?? ''))
      .length,
    1,
    'The full migration fixture must run once, without the old serial invocation',
  );
  assert.ok(job.steps.indexOf(runtime) > job.steps.indexOf(find('Verify restored compiled workspace dependencies')));
  assert.ok(job.steps.indexOf(migration) > job.steps.indexOf(runtime));
}

const verificationBody = './.github/workflows/studio-server-verification-jobs.yml';
const publishActionPath = './deploy/studio-server/scripts/actions/publish-qualification-images';
const mainOnly = "${{ github.ref == 'refs/heads/main' }}";
const earlyHaRequested = "github.event_name == 'workflow_dispatch' && inputs.early_ha_preparation == true";

export function assertSchedulingDiagnostic(measurement) {
  const pilot = measurement.jobs['retained-budget-pilot'];
  assert.deepEqual(needs(pilot), ['lifecycle-source']);
  assert.equal(
    pilot.if,
    "${{ !cancelled() && ((inputs.application_build_run_id == '' && inputs.focused_case == 'full' && needs.lifecycle-source.result == 'skipped') || (inputs.focused_case == 'scheduling' && needs.lifecycle-source.result == 'success')) }}",
  );
  assert.equal(pilot['timeout-minutes'], 10);
  assert.match(
    pilot.steps[0].run,
    /if \[\[ "\$FOCUSED_CASE" == full \]\]; then\s+test "\$GITHUB_REF" = refs\/heads\/main/,
  );
  assert.match(pilot.steps[0].run, /test -z "\$APPLICATION_BUILD_RUN_ID"/);
  const scheduling = pilot.steps.find((s) => s.name === 'Verify isolated hard-spread scheduling');
  assert.equal(scheduling.if, "${{ inputs.focused_case == 'scheduling' }}");
  assert.equal(scheduling['timeout-minutes'], 2);
  assert.equal(scheduling['continue-on-error'], undefined);
  assert.match(scheduling.run, /verify-ha-scheduling\.mjs/);
  assert.equal(
    pilot.steps.find((s) => s.name === 'Check retained budget through idle upgrade').if,
    "${{ inputs.focused_case == 'full' }}",
  );
  const create = pilot.steps.find((s) => s.name === 'Create disposable cluster');
  assert.match(create.run, /--config deploy\/studio-server\/scripts\/kind-managed-release-cluster.yaml/);
  assert.equal(create['timeout-minutes'], 2);
  assert.equal(
    pilot.steps.find((s) => s.name === 'Verify disposable cluster cleanup').if,
    "${{ always() && steps.cluster.outcome != 'skipped' }}",
  );
  assert.equal(
    pilot.steps.at(-1).with.path.trim(),
    'artifacts/ha-scheduling/scheduling.json\nartifacts/ha-scheduling/cleanup.json',
  );
}

export function assertRetainedAdmission(measurement, publisher) {
  const full = measurement.jobs['retained-lifecycle-pilot'];
  const focused = measurement.jobs['retained-focused-pilot'];
  for (const job of [full, focused]) {
    const checkout = job.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    assert.equal(checkout?.with?.['fetch-depth'], 0, 'Retained pilots require their historical source trees');
    assert.equal(checkout.if, undefined);
    assert.equal(checkout['continue-on-error'], undefined);
  }
  const find = (job, name) => {
    const found = job.steps.filter((s) => s.name === name);
    assert.equal(found.length, 1, 'Missing or duplicated ' + name);
    return found[0];
  };
  const gate = find(full, 'Verify the mixed-version browser prerequisite');
  assert.equal(gate.env.BROWSER_RUN, '${{ inputs.browser_diagnostic_run_id }}');
  assert.equal(gate.if, "${{ inputs.focused_case == 'full' }}");
  assert.equal(gate['continue-on-error'], undefined);
  assert.match(gate.run, /verify-retained-prerequisite\.mjs browser/);
  for (const name of ['Build an unpublished exact-source actor', 'Create the owned pilot cluster'])
    assert.ok(full.steps.indexOf(gate) < full.steps.indexOf(find(full, name)), 'Admit before expensive work');
  const lifecycleSelection = find(full, 'Select the lifecycle application');
  assert.equal(full.env.FOCUSED_CASE, '${{ inputs.focused_case }}');
  assert.equal(lifecycleSelection.if, undefined);
  assert.equal(lifecycleSelection['continue-on-error'], undefined);
  assert.match(
    lifecycleSelection.run,
    /if \[\[ "\$FOCUSED_CASE" == recovery \]\]; then\s+yarn node scripts\/ci\/verify-retained-prerequisite\.mjs recovery-application/,
  );
  assert.match(
    lifecycleSelection.run,
    /else\s+yarn node scripts\/ci\/verify-retained-prerequisite\.mjs application[^\n]+\n\s*fi/,
  );
  const images = find(full, 'Verify lifecycle input images');
  assert.equal(images.if, undefined);
  assert.equal(images['continue-on-error'], undefined);
  assert.match(images.run, /timeout 30s docker manifest inspect "\$image"/);
  assert.ok(full.steps.indexOf(lifecycleSelection) < full.steps.indexOf(images));
  assert.ok(full.steps.indexOf(images) < full.steps.indexOf(find(full, 'Build an unpublished exact-source actor')));
  const freeze = find(focused, 'Freeze and verify available diagnostic inputs');
  const selection = find(focused, 'Select the immutable diagnostic application');
  assert.equal(selection.if, undefined);
  assert.equal(selection['continue-on-error'], undefined);
  assert.match(selection.run, /verify-retained-prerequisite\.mjs application/);
  assert.doesNotMatch(selection.run, /recovery-application/);
  assert.ok(focused.steps.indexOf(selection) < focused.steps.indexOf(freeze));
  assert.equal(freeze.if, undefined);
  assert.equal(freeze['continue-on-error'], undefined);
  assert.ok(
    focused.steps.indexOf(freeze) < focused.steps.indexOf(find(focused, 'Create the independently owned cluster')),
  );
  assert.equal(find(focused, 'Prepare the pinned diagnostic browser').if, "${{ inputs.focused_case == 'browser' }}");
  assert.equal(
    find(focused, 'Stop the owned diagnostic browser').if,
    "${{ always() && steps.browser.outputs.container_id != '' }}",
  );
  const admission = publisher.jobs.admission;
  assert.deepEqual(needs(admission), ['source-contracts']);
  assert.equal(admission.if, mainOnly);
  assert.equal(admission['timeout-minutes'], 8);
  assert.deepEqual(admission.permissions, { contents: 'read', actions: 'read', packages: 'read' });
  assert.doesNotMatch(
    JSON.stringify(admission),
    /workspace.*build|build-temporary-staging-actor|ha-kind-cluster|qualified-release/,
  );
  assert.ok(admission.steps.some((s) => s.name === 'Read the exact predecessor'));
  const fetch = find(admission, 'Fetch selected application source');
  assert.equal(fetch.if, undefined);
  assert.equal(fetch['continue-on-error'], undefined);
  assert.equal(fetch['timeout-minutes'], 1);
  assert.equal(
    fetch.run.trim(),
    [
      'app_source="$(jq -er \'.source.sha\' "$CANDIDATE_RELEASE_MANIFEST")"',
      '[[ "$app_source" =~ ^[a-f0-9]{40}$ ]]',
      'git fetch --depth=1 --filter=blob:none --no-tags origin "$app_source"',
    ].join('\n'),
  );
  assert.ok(admission.steps.indexOf(fetch) < admission.steps.indexOf(find(admission, 'Read the exact predecessor')));
  const compatible = find(admission, 'Verify tooling matches the selected application');
  assert.ok(admission.steps.indexOf(compatible) > admission.steps.indexOf(fetch));
  assert.equal(compatible.if, undefined);
  assert.equal(compatible['continue-on-error'], undefined);
  assert.match(compatible.run, /assertToolingCompatibleSource.*CANDIDATE_RELEASE_MANIFEST.*GITHUB_SHA/);
  assert.deepEqual(needs(publisher.jobs.publish), ['source-contracts', 'admission']);
  assert.equal(publisher.on.workflow_dispatch.inputs.application_build_run_id.required, true);
  assert.equal(publisher.on.workflow_call.inputs.application_build_run_id.required, true);
  assert.equal(publisher.jobs['verify-repository'].uses, verificationBody);
  assert.deepEqual(needs(publisher.jobs['verify-repository']), ['source-contracts']);
  assert.equal(publisher.jobs['verify-repository'].if, undefined);
}

// GitHub also accepts owner/repo/path@ref. Resolve it for discovery, then
// require the local spelling so the gate and its consumer use the same commit.
function repositoryUse(uses) {
  const local = uses?.replace(/^valerypopoff\/rivet2\.0\/(.+)@[^@]+$/i, './$1');
  return local?.startsWith('./') ? './' + posix.normalize(local).replace(/\/$/, '') : undefined;
}

export function assertSharedCallers(configurations) {
  const expected = new Map([
    [
      verificationBody,
      [
        'studio-server-images.yml#verify-repository',
        'studio-server-publish-qualification-images.yml#verify-repository',
        'studio-server-verify.yml#full-verification',
      ],
    ],
    [
      publishActionPath,
      ['studio-server-images.yml#qualification-actor', 'studio-server-publish-qualification-images.yml#publish'],
    ],
  ]);
  const found = new Map([...expected.keys()].map((target) => [target, []]));
  for (const [file, manifest] of configurations) {
    for (const [id, job] of Object.entries(manifest.jobs ?? { composite: manifest.runs })) {
      for (const use of [job.uses, ...(job.steps ?? []).map((step) => step.uses)].filter(Boolean)) {
        const local = repositoryUse(use);
        if (!found.has(local)) continue;
        assert.equal(use, local, 'Both entry points must use the checked-out commit');
        found.get(local).push(`${file}#${id}`);
      }
    }
  }
  for (const [target, callers] of expected)
    assert.deepEqual(
      found.get(target).sort(),
      callers.map((caller) => '.github/workflows/' + caller),
      `Unexpected callers of ${target}`,
    );

  // Count source calls along every local workflow path, including calls inside a newly added lane.
  function sourceCalls(file, stack = []) {
    assert.ok(!stack.includes(file), 'Reusable workflow cycle at ' + file);
    const jobs = configurations.get(file)?.jobs;
    assert.ok(jobs, 'Missing local workflow ' + file);
    return Object.entries(jobs).flatMap(([id, job]) => {
      const callee = repositoryUse(job.uses);
      if (!callee?.startsWith('./.github/workflows/')) return [];
      assert.equal(job.uses, callee, 'Reusable workflows on a source-checked path must use the checked-out commit');
      if (callee === './.github/workflows/studio-server-source-contracts.yml') return [id];
      return sourceCalls(callee.slice(2), [...stack, file]).map((child) => id + '/' + child);
    });
  }
  for (const file of [
    'studio-server-images.yml',
    'studio-server-verify.yml',
    'studio-server-publish-qualification-images.yml',
  ])
    assert.deepEqual(
      sourceCalls('.github/workflows/' + file),
      ['source-contracts'],
      'Exactly one direct source check in ' + file,
    );
}

function assertSharedSourceRouting({ images, verify, work, publisher, publishAction }) {
  const imageJobs = images.jobs;
  const callers = [verify.jobs['full-verification'], imageJobs['verify-repository']];
  for (const job of callers) {
    assert.equal(job.uses, verificationBody);
    assert.deepEqual(needs(job), ['source-contracts']);
    for (const key of ['if', 'secrets']) assert.equal(job[key], undefined);
  }
  assert.equal(imageJobs.changes, undefined, 'Image builds always require full verification');
  assert.equal(imageJobs['source-contracts'].if, undefined);
  assert.equal(imageJobs['source-contracts'].needs, undefined);
  assert.deepEqual(Object.keys(work.on), ['workflow_call']);
  const inputs = work.on.workflow_call.inputs;
  assert.deepEqual(Object.keys(inputs), ['report_critical_path']);
  assert.equal(inputs.report_critical_path.type, 'boolean');
  assert.equal(inputs.report_critical_path.default, false);
  assert.equal(callers[0].with, undefined);
  assert.deepEqual(callers[1].with, { report_critical_path: true });
  assert.deepEqual(work.permissions, { actions: 'read', contents: 'read' });
  assert.deepEqual(callers[1].concurrency, verify.concurrency);
  assert.equal(work.concurrency, undefined);
  assert.deepEqual(needs(verify.jobs['source-contracts']), ['changes']);
  assert.equal(verify.jobs['source-contracts'].if, "needs.changes.outputs.relevant == 'true'");
  assert.deepEqual(Object.keys(verify.jobs).sort(), ['changes', 'full-verification', 'source-contracts', 'verify']);
  const summary = verify.jobs.verify;
  assert.equal(summary.if, 'always()');
  assert.deepEqual(needs(summary), ['changes', 'source-contracts', 'full-verification']);
  const decide = summary.steps[0];
  assert.equal(decide.shell, 'node {0}');
  assert.deepEqual(decide.env, {
    CLASSIFICATION_RESULT: '${{ needs.changes.result }}',
    RELEVANT: '${{ needs.changes.outputs.relevant }}',
    SOURCE_RESULT: '${{ needs.source-contracts.result }}',
    VERIFICATION_RESULT: '${{ needs.full-verification.result }}',
  });
  for (const item of [summary, decide]) assert.equal(item['continue-on-error'], undefined);
  assert.equal(decide.if, undefined);

  // Every work lane needs a successful result, including a newly added lane.
  const gate = work.jobs.verify;
  assert.equal(gate.if, 'always()');
  const laneIds = Object.keys(work.jobs)
    .filter((id) => id !== 'verify')
    .sort();
  assert.deepEqual(needs(gate).toSorted(), laneIds);
  const check = gate.steps[0];
  assert.equal(check.shell, 'bash');
  assert.equal(check.if, undefined);
  for (const item of [gate, check]) assert.equal(item['continue-on-error'], undefined);
  assert.deepEqual(
    Object.values(check.env).sort(),
    laneIds.map((id) => '${{ needs.' + id + '.result }}'),
  );
  const loop = /^for result in (.+); do\n  test "\$result" = success \|\| exit 1\ndone$/.exec(check.run.trim());
  assert.ok(loop, 'Every non-success result must stop verification');
  assert.deepEqual(
    loop[1].split(' ').sort(),
    Object.keys(check.env)
      .map((key) => '"$' + key + '"')
      .sort(),
  );
  for (const id of laneIds) {
    const lane = work.jobs[id];
    for (const key of ['uses', 'if', 'continue-on-error']) assert.equal(lane[key], undefined, id);
  }

  for (const [id, job] of Object.entries(work.jobs)) {
    let localAction = false;
    for (const step of job.steps ?? []) {
      if (step.uses?.startsWith('actions/checkout@'))
        assert.equal(localAction, false, `Post-job local action source must survive: ${id}`);
      if (step.uses?.startsWith('./')) localAction = true;
    }
  }
  const receiptCheckout = gate.steps.filter((step) => step.uses?.startsWith('actions/checkout@'));
  assert.equal(receiptCheckout.length, 1, 'Integration receipt and timing share one checkout');
  assert.equal(receiptCheckout[0].id, 'receipt_checkout');
  assert.deepEqual(receiptCheckout[0].with, { 'persist-credentials': false });

  assert.equal(publisher.jobs['source-contracts'].if, mainOnly);
  const measurement = readWorkflowConfiguration(
    new URL('../../.github/workflows/studio-server-retained-budget-pilot.yml', import.meta.url),
  ).workflow;
  assert.deepEqual(Object.keys(measurement.on), ['workflow_dispatch']);
  assert.deepEqual(measurement.permissions, { contents: 'read' });
  assert.deepEqual(Object.keys(measurement.jobs), [
    'retained-budget-pilot',
    'lifecycle-source',
    'retained-lifecycle-pilot',
    'retained-focused-pilot',
  ]);
  const pilot = measurement.jobs['retained-budget-pilot'];
  assert.equal(pilot.permissions, undefined);
  assert.equal(pilot.steps[0].env.EXPECTED_SHA, '${{ inputs.tooling_sha }}');
  assert.match(pilot.steps[0].run, /test "\$EXPECTED_SHA" = "\$GITHUB_SHA"/);
  assertSchedulingDiagnostic(measurement);
  const localPilot = measurement.jobs['retained-lifecycle-pilot'];
  const focused = measurement.jobs['retained-focused-pilot'];
  assertRetainedAdmission(measurement, publisher);
  assert.deepEqual(measurement.on.workflow_dispatch.inputs.focused_case.options, [
    'full',
    'idle',
    'recovery',
    'browser',
    'scheduling',
  ]);
  assert.deepEqual(needs(focused), ['lifecycle-source']);
  assert.deepEqual(focused.permissions, { contents: 'read', actions: 'read', packages: 'read' });
  assert.equal(focused['timeout-minutes'], 45);
  assert.equal(focused.env.RIVET_HA_MODE, 'portable');
  assert.equal(focused.if, "${{ inputs.focused_case == 'idle' || inputs.focused_case == 'browser' }}");
  assert.equal(
    localPilot.if,
    "${{ inputs.focused_case == 'recovery' || (inputs.application_build_run_id != '' && inputs.focused_case == 'full') }}",
  );
  assert.ok(focused.steps.some((s) => /ci-retained-focused\.mjs/.test(s.run ?? '')));
  assert.ok(
    focused.steps.some((s) => /prepare-focused-retained\.mjs settle/.test(s.run ?? '') && s.if.includes('always()')),
  );
  assert.ok(
    !focused.steps.some((s) =>
      /build-temporary-staging-actor|run-retained-lifecycle\.mjs|docker build/.test(s.run ?? ''),
    ),
  );
  assert.deepEqual(needs(localPilot), ['lifecycle-source']);
  assert.deepEqual(localPilot.permissions, { contents: 'read', actions: 'read', packages: 'read' });
  assert.equal(localPilot['timeout-minutes'], 45);
  assert.equal(localPilot.env.RIVET_HA_MODE, 'portable');
  assert.ok(localPilot.steps.some((s) => /run-retained-lifecycle\.mjs pilot-run/.test(s.run ?? '')));
  assert.ok(
    localPilot.steps.some(
      (s) => /run-retained-lifecycle\.mjs pilot-settle/.test(s.run ?? '') && s.if.includes('always()'),
    ),
  );
  assert.ok(!JSON.stringify(localPilot).includes('qualification-tooling-validation-'));
  assert.ok(!localPilot.steps.some((s) => s.uses === publishActionPath));
  assert.deepEqual(imageJobs['qualification-actor'].concurrency, publisher.concurrency);
  assert.equal(publisher.jobs.publish.concurrency, undefined);
  assert.equal(publishAction.runs.using, 'composite');
  for (const job of [publisher.jobs.publish, imageJobs['qualification-actor']]) {
    assert.equal(job.if, mainOnly);
    assert.deepEqual(
      needs(job),
      job === publisher.jobs.publish ? ['source-contracts', 'admission'] : ['source-contracts'],
    );
    assert.equal(job['runs-on'], 'ubuntu-latest');
    assert.equal(job['timeout-minutes'], 75);
    assert.equal(job['continue-on-error'], undefined);
    const [checkout, publish] = job.steps;
    assert.equal(job.steps.length, 2);
    assert.match(checkout.uses, /^actions\/checkout@[a-f0-9]{40}$/);
    assert.deepEqual(checkout.with, { 'persist-credentials': false });
    assert.equal(publish.uses, publishActionPath);
    assert.equal(publish.with['cache-mode'], "${{ vars.RIVET_QUALIFICATION_CACHE || 'gha' }}");
    for (const step of job.steps) {
      assert.equal(step.if, undefined);
      assert.equal(step['continue-on-error'], undefined);
    }
  }
  assert.equal(publisher.jobs.publish.steps[1].with.application_build_run_id, '${{ inputs.application_build_run_id }}');
  assert.equal(imageJobs['qualification-actor'].steps[1].with.application_build_run_id, undefined);
  assert.equal(publisher.on.workflow_dispatch.inputs.application_build_run_id.required, true);
  assert.equal(publisher.on.workflow_call.inputs.application_build_run_id.required, true);

  const required = [
    'source-contracts',
    'verify-repository',
    'build-and-push',
    'release-manifest',
    'scan-images',
    'fast-container-smoke',
    'kubernetes-adapters',
  ];
  const optional = [
    'managed-kubernetes-provider-gate',
    'managed-kubernetes-capacity-gate',
    'managed-kubernetes-evaluation-gate',
  ];
  const promote = imageJobs['promote-images'];
  assert.deepEqual(needs(promote).toSorted(), [...required, ...optional, 'qualification-validation'].sort());
  const conditions = [
    'always()',
    ...required.map((id) => `needs.${id}.result == 'success'`),
    "(github.ref != 'refs/heads/main' || needs.qualification-validation.result == 'success')",
    ...optional.map((id) => `(needs.${id}.result == 'success' || needs.${id}.result == 'skipped')`),
    "(github.event_name != 'workflow_dispatch' || inputs.run_managed_kubernetes_capacity_observe != true)",
  ];
  assert.equal(promote.if, '${{ ' + conditions.join(' && ') + ' }}');
}

/** Structural owner for prerequisite failure/skip/cancellation propagation.
 * Uses GitHub's default success condition, never a custom status evaluator. */
export function assertFastReleasePolicy(configuration) {
  const { images, verify, work, publisher, publishAction, source, build } = configuration;
  assertSharedSourceRouting(configuration);
  const shared = './.github/workflows/studio-server-source-contracts.yml';
  for (const workflow of [images, verify, publisher, build]) {
    const call = workflow.jobs['source-contracts'];
    assert.equal(call.uses, shared);
    assert.equal(call.strategy, undefined, 'A matrix would repeat the source suite');
  }
  depends(build.jobs['compiled-artifacts'], 'source-contracts');
  const producer = images.jobs['build-and-push'];
  assert.deepEqual(needs(producer), ['source-contracts'], 'Keep full verification parallel with builds');
  assert.equal(producer.if, undefined, 'Candidate builds require a successful source gate');
  assert.equal(producer['continue-on-error'], undefined, 'Candidate build failures must block promotion');
  const earlyScan = producer.steps.find((s) => s.name === 'Scan every published architecture immediately');
  assert.ok(earlyScan, 'Each image must be scanned before its build job completes');
  assert.equal(earlyScan.if, undefined, 'Reused images must also be freshly scanned');
  assert.equal(earlyScan['continue-on-error'], undefined, 'Image scan failures must stop verification');
  assert.match(earlyScan.run, /node scripts\/ci\/scan-container-images\.mjs/);
  const scanGate = images.jobs['scan-images'];
  assert.equal(
    scanGate.name,
    'Scan runtime image (${{ matrix.service }})',
    'Preserve existing security status contexts',
  );
  assert.deepEqual(needs(scanGate), ['release-manifest']);
  const scanProof = scanGate.steps.find((s) => s.name === 'Verify every scanned digest and architecture');
  assert.equal(
    scanProof?.run,
    'node scripts/ci/verify-container-scan.mjs --manifest artifacts/studio-server-release-manifest/candidate-release-manifest.json --service ${{ matrix.service }} --input artifacts/container-security/${{ matrix.service }}',
  );
  assert.equal(scanProof.if, undefined);
  assert.equal(scanProof['continue-on-error'], undefined);
  const scanDownload = scanGate.steps.find((s) => s.name === 'Download component scan evidence');
  const scanUpload = producer.steps.find((s) => s.name === 'Retain container vulnerability evidence');
  const artifact = 'container-security-${{ matrix.service }}-${{ github.run_id }}-${{ github.run_attempt }}';
  assert.equal(scanDownload?.with?.name, artifact);
  assert.equal(scanDownload.with.path, 'artifacts/container-security/${{ matrix.service }}');
  assert.equal(scanUpload?.with?.name, artifact);
  assert.equal(scanUpload.if, '${{ always() }}');
  assert.equal(scanUpload.with['if-no-files-found'], 'error');
  for (const job of ['build-studio-server', 'repository-contracts', 'host-compatibility', 'deployment-command-tests'])
    assert.deepEqual(needs(work.jobs[job]), []);
  const deploymentCommands = work.jobs['deployment-command-tests'];
  const commandTests = deploymentCommands.steps.find((step) => step.name === 'Run deployment command journeys');
  assert.equal(commandTests?.run, 'yarn node --test deploy/studio-server/scripts/deployment-command.test.mjs');
  assert.equal(commandTests.if, undefined, 'Deployment command tests must not be conditional');
  assert.equal(commandTests['continue-on-error'], undefined, 'Deployment command failures must block verification');
  const builder = publishAction.runs.steps.find((s) => s.name === 'Configure cache builder with classic-store output');
  assert.equal(builder.with.driver, 'docker-container', 'Cached publication requires the archive-compatible builder');
  const publication = publishAction.runs.steps.find(
    (s) => s.name === 'Build exact source, verify archives, scan and publish immutable images',
  );
  assert.equal(publication.env.RIVET_QUALIFICATION_BUILDER, builder.with.name);
  assert.equal(publication.run, 'corepack yarn node scripts/build-and-publish-qualification-images.mjs');
  assert.equal(publication.if, undefined);
  assert.equal(publication['continue-on-error'], undefined);
  const receipt = publishAction.runs.steps.find(
    (step) => step.with?.name === 'qualification-image-publication-${{ github.run_id }}-${{ github.run_attempt }}',
  );
  assert.ok(receipt?.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(receipt.with['if-no-files-found'], 'error');
  assert.equal(receipt.if, undefined);
  assert.equal(receipt['continue-on-error'], undefined);
  assert.ok(publishAction.runs.steps.some((s) => s.uses === './.github/actions/build-cache-runtime'));
  const adapters = images.jobs['kubernetes-adapters'];
  assert.deepEqual(needs(adapters), ['source-contracts']);
  assert.equal(adapters.if, undefined);
  assert.equal(adapters['continue-on-error'], undefined);
  assert.deepEqual(Object.keys(source.on), ['workflow_call']);
  assert.deepEqual(source.permissions, { contents: 'read' });
  assert.deepEqual(Object.keys(source.jobs), ['source'], 'The source workflow must remain one self-contained job');
  const sourceJob = source.jobs.source;
  assert.equal(sourceJob.strategy, undefined, 'A matrix would repeat the source suite');
  assert.equal(sourceJob.if, undefined, 'The source job must run whenever called');
  assert.equal(sourceJob['continue-on-error'], undefined);
  assert.equal(sourceJob['timeout-minutes'], 8);
  const { steps } = sourceJob;
  const checkout = steps.find((step) => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout?.['timeout-minutes'], 5);
  assert.deepEqual(
    checkout.with,
    { 'persist-credentials': false, 'fetch-depth': 1, 'fetch-tags': false },
    'Source acquisition must fetch the complete shallow tree without deferred checkout downloads',
  );
  assert.equal(checkout.env?.GIT_HTTP_LOW_SPEED_LIMIT, '1024');
  assert.equal(checkout.env?.GIT_HTTP_LOW_SPEED_TIME, '30');
  function requiredCommand(command, label) {
    const matches = steps.filter((step) => step.run === command);
    assert.equal(matches.length, 1, label + ' must run exactly once');
    assert.equal(matches[0].if, undefined, label + ' must be unconditional');
    assert.equal(matches[0]['continue-on-error'], undefined, label + ' must block expensive work on failure');
    return matches[0];
  }
  const formatting = requiredCommand('yarn prettier:check', 'Formatting');
  const suite = requiredCommand('yarn node scripts/ci/verify-rollout-source.mjs', 'The complete source suite');
  assert.ok(
    steps.indexOf(formatting) < steps.indexOf(suite),
    'Formatting must fail before the rollout source tests and downstream builds',
  );
  assert.ok(
    !Object.values(build.jobs).some((job) => job.steps?.some((step) => /\bprettier:check\b/.test(step.run ?? ''))),
    'Build must use the shared formatting result instead of repeating it after expensive work',
  );
  const commands = steps.map((s) => s.run ?? '').join('\n');
  assert.match(commands, /--immutable --immutable-cache/);
  assert.match(commands, /--mode=skip-build\b/);
  assert.doesNotMatch(commands, /studio-server:build|docker|gcloud/);
  const nativeTools = steps.find((s) => s.name === 'Install native provider test tools');
  assert.equal(nativeTools?.['timeout-minutes'], 2);
  assert.equal(nativeTools.env.KUBECTL_VERSION, 'v1.36.6');
  assert.equal(nativeTools.env.HELM_VERSION, 'v3.22.1');
  assert.equal(nativeTools.run.trim(), 'bash scripts/ci/install-native-provider-tools.sh --github-env');
  const installer = fs.readFileSync(new URL('./install-native-provider-tools.sh', import.meta.url), 'utf8');
  assert.equal((installer.match(/sha256sum -c -/g) ?? []).length, 2);
  for (const [tool, version] of Object.entries(nativeTools.env))
    assert.ok(installer.includes('${' + tool + ':-' + version + '}'));
  assert.match(installer, /RIVET_K8S_HELM_BIN=.*\$GITHUB_ENV/);
  assert.equal(nativeTools.if, undefined);
  assert.equal(nativeTools['continue-on-error'], undefined);
  const native = requiredCommand(
    'yarn node scripts/ci/verify-rollout-source.mjs --native-provider',
    'Native provider contracts',
  );
  assert.equal(native['timeout-minutes'], 2);
  assert.ok(steps.indexOf(nativeTools) < steps.indexOf(native));
}

export function assertEarlyHaPolicy(images) {
  for (const id of [
    'managed-kubernetes-early-upgrade',
    'managed-kubernetes-upgrade',
    'managed-kubernetes-release-gate',
    'managed-kubernetes-ha-evidence',
  ])
    assert.equal(images.jobs[id], undefined, 'Broad cluster journeys are retired from the candidate path');
  const promotion = images.jobs['promote-images'];
  const download = promotion.steps.find((s) => s.name === 'Download component integration evidence');
  assert.equal(download.with.name, 'qualification-tooling-validation-${{ github.run_id }}-${{ github.run_attempt }}');
  assert.equal(download.if, "${{ github.ref == 'refs/heads/main' }}");
  assert.equal(download['continue-on-error'], undefined);
  const attest = promotion.steps.find((s) => s.name === 'Attest promoted release manifest');
  assert.match(attest.run, /--integration-evidence artifacts\/component-integration\/validation\.json/);
  assert.doesNotMatch(attest.run, /--ha-evidence/);
}
