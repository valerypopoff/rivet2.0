import test from 'node:test';
import { Script } from 'node:vm';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { isToolingOnlyPath } from '../../deploy/studio-server/scripts/lib/release-tooling.mjs';
import { classifyChangedPaths } from './ci-change-policy.mjs';
import {
  kubernetesContractTests,
  linuxHousekeepingTests,
  nativeProviderTests,
  rolloutSourceTests,
} from './rollout-test-suites.mjs';
import {
  assertFastReleasePolicy,
  assertRecoveryProofJoin,
  assertSharedCallers,
  assertParallelMigrationVerification,
  assertPinnedProviderHelm,
  assertEarlyHaPolicy,
  assertRetainedAdmission,
  assertSchedulingDiagnostic,
  readWorkflowConfiguration,
  selectsPushPath,
} from './release-workflow-policy.mjs';

const workflows = Object.fromEntries(
  Object.entries({
    images: 'studio-server-images.yml',
    reusable: 'studio-server-ha-scenario.yml',
    recovery: 'studio-server-actor-recovery.yml',
    adapters: 'studio-server-kubernetes-adapters.yml',
    finalizer: 'studio-server-finalize-tooling.yml',
    verify: 'studio-server-verify.yml',
    work: 'studio-server-verification-jobs.yml',
    publishAction: '../../deploy/studio-server/scripts/actions/publish-qualification-images/action.yml',
    publisher: 'studio-server-publish-qualification-images.yml',
    source: 'studio-server-source-contracts.yml',
    build: 'build.yml',
  }).map(([key, file]) => [
    key,
    readWorkflowConfiguration(new URL('../../.github/workflows/' + file, import.meta.url)).workflow,
  ]),
);
const fixture = () => structuredClone(workflows);
const step = (job, name) => {
  const found = job.steps.find((s) => s.name === name);
  assert.ok(found, 'Missing test target: ' + name);
  return found;
};
const removeStep = (job, name) => job.steps.splice(job.steps.indexOf(step(job, name)), 1);
const checkout = (job) => job.steps.find((s) => s.uses?.startsWith('actions/checkout@'));

for (const reportCriticalPath of [false, true])
  test(`verification keeps local action source through post-job cleanup: timing=${reportCriticalPath}`, () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-checkout-lifetime-'));
    const hooks = path.join(folder, 'empty-hooks');
    fs.mkdirSync(hooks);
    const git = (args, input) =>
      execFileSync(
        'git',
        [
          '--no-replace-objects',
          '-c',
          `core.hooksPath=${hooks}`,
          '-c',
          'core.fsmonitor=false',
          '-c',
          'commit.gpgsign=false',
          '-c',
          'user.name=Fixture',
          '-c',
          'user.email=fixture@example.test',
          ...args,
        ],
        { cwd: folder, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
      );
    const action = '.github/actions/setup-yarn/action.yml';
    try {
      for (const file of [action, 'scripts/ci/job-timing.mjs']) {
        fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
        fs.writeFileSync(path.join(folder, file), 'fixture\n');
      }
      git(['init', '--quiet', `--template=${hooks}`]);
      git(['add', action, 'scripts/ci/job-timing.mjs']);
      git(['commit', '--quiet', '-m', 'fixture']);
      let localActionRan = false;
      for (const step of workflows.work.jobs.verify.steps) {
        if (
          step.uses?.startsWith('actions/checkout@') &&
          admitsJob(step, {
            results: {},
            ancestors: [],
            inputs: { report_critical_path: reportCriticalPath },
          })
        ) {
          if (step.with?.['sparse-checkout'])
            git(['sparse-checkout', 'set', '--no-cone', '--stdin'], step.with['sparse-checkout'] + '\n');
          else git(['sparse-checkout', 'disable']);
        }
        if (step.uses === './.github/actions/setup-yarn') {
          assert.equal(fs.existsSync(path.join(folder, action)), true);
          localActionRan = true;
        }
      }
      assert.equal(localActionRan, true);
      assert.equal(
        fs.existsSync(path.join(folder, action)),
        true,
        'The local action definition must remain available for GitHub post-job hooks',
      );
    } finally {
      assert.equal(path.dirname(folder), path.resolve(os.tmpdir()));
      assert.ok(path.basename(folder).startsWith('rivet-checkout-lifetime-'));
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

// GitHub implicitly adds success() unless a status function is present. It
// checks the dependency chain, including a skipped ancestor of successful needs.
const admitsJob = (
  job,
  { branch = 'main', results, ancestors, cancelled = false, eventName = 'push', inputs = {} },
) => {
  const expression = (job.if ?? 'true').replace(/^\$\{\{\s*|\s*\}\}$/g, '').replace(/needs\.([\w-]+)/g, 'needs["$1"]');
  const explicitStatus = /\b(?:always|cancelled|success|failure)\s*\(/.test(expression);
  return (
    (explicitStatus || ancestors.every((result) => result === 'success')) &&
    new Script(expression).runInNewContext({
      github: { ref: `refs/heads/${branch}`, event_name: eventName },
      inputs,
      needs: Object.fromEntries(Object.entries(results).map(([name, result]) => [name, { result }])),
      cancelled: () => cancelled,
      always: () => true,
    })
  );
};

test('component joins survive skipped ancestors but reject each failed, skipped or cancelled prerequisite', () => {
  for (const workflow of [workflows.images, workflows.publisher]) {
    const job = workflow.jobs['qualification-validation'];
    const good = Object.fromEntries(job.needs.map((k) => [k, 'success']));
    assert.equal(admitsJob(job, { results: good, ancestors: ['skipped'] }), true);
    for (const name of job.needs)
      for (const result of ['skipped', 'failure', 'cancelled', ''])
        assert.equal(admitsJob(job, { results: { ...good, [name]: result }, ancestors: ['skipped'] }), false);
    assert.equal(admitsJob(job, { results: good, ancestors: [], cancelled: true }), false);
    assert.equal(admitsJob(job, { results: good, ancestors: [], branch: 'develop' }), false);
  }
});

test('main cannot be green when qualification validation or image promotion is skipped', () => {
  const job = workflows.images.jobs['release-complete'];
  assert.ok(job, 'Main requires a terminal completion check');
  assert.equal(admitsJob(job, { results: {}, ancestors: ['skipped'] }), true);
  assert.equal(admitsJob(job, { branch: 'staging', results: {}, ancestors: ['skipped'] }), false);
  for (const eventName of ['push', 'schedule', 'workflow_dispatch'])
    for (const observe of [false, true])
      assert.equal(
        admitsJob(job, {
          eventName,
          inputs: { run_managed_kubernetes_capacity_observe: observe },
          results: {},
          ancestors: ['skipped'],
        }),
        !(eventName === 'workflow_dispatch' && observe),
      );
  const command = job.steps[0].run.match(/^node -e '([^']+)'\s*$/)?.[1];
  assert.ok(command, 'Exercise the actual dependency-result check');
  for (const qualification of ['success', 'skipped', 'failure', 'cancelled', ''])
    for (const promotion of ['success', 'skipped', 'failure', 'cancelled', '']) {
      const run = () =>
        new Script(command).runInNewContext({
          require: (name) => {
            assert.equal(name, 'node:assert/strict');
            return assert;
          },
          process: { env: { QUALIFICATION_RESULT: qualification, PROMOTION_RESULT: promotion } },
        });
      if (qualification === 'success' && promotion === 'success') assert.doesNotThrow(run);
      else assert.throws(run);
    }
});

test('selected scheduler failures cannot turn into success or an accepted skip', () => {
  const command = workflows.adapters.jobs.verify.steps[0].run.match(/node -e '([^']+)'/)?.[1];
  assert.ok(command);
  for (const selected of ['true', 'false', '', 'maybe'])
    for (const result of ['success', 'skipped', 'failure', 'cancelled']) {
      const run = () =>
        new Script(command).runInNewContext({
          require: () => assert,
          process: { env: { SELECT: 'success', SCHEDULING: selected, RESULT: result } },
        });
      if ((selected === 'true' && result === 'success') || (selected === 'false' && result === 'skipped'))
        assert.doesNotThrow(run);
      else assert.throws(run);
    }
});

test('both publication routes require both cleaned proofs and one canonical finalizer', () => {
  assertRecoveryProofJoin(fixture());
  for (const change of [
    (f) => {
      f.images.jobs['qualification-validation'].needs.pop();
    },
    (f) => {
      f.publisher.jobs['qualification-validation'].needs.pop();
    },
    (f) => {
      f.images.jobs['qualification-validation'].if = 'always()';
    },
    (f) => {
      f.images.jobs['qualification-validation'].if = "${{ github.ref == 'refs/heads/main' }}";
    },
    (f) => {
      delete f.publisher.jobs['qualification-validation'].if;
    },
    (f) => {
      delete f.images.jobs['release-complete'];
    },
    (f) => {
      f.images.jobs['release-complete'].steps[0].env.QUALIFICATION_RESULT = 'success';
    },
    (f) => {
      f.images.jobs['release-complete'].steps[0]['continue-on-error'] = true;
    },
    (f) => {
      f.finalizer.jobs.finalize.steps.find(
        (s) => s.name === 'Validate component integration and packaged lifecycle',
      ).if = 'false';
    },
  ]) {
    const f = fixture();
    change(f);
    assert.throws(() => assertRecoveryProofJoin(f));
  }
});

test('the isolated scheduling diagnostic requires source success, stops on cancellation, and preserves the legacy budget lane', () => {
  const measurement = readWorkflowConfiguration(
    new URL('../../.github/workflows/studio-server-retained-budget-pilot.yml', import.meta.url),
  ).workflow;
  assertSchedulingDiagnostic(measurement);
  const expression = measurement.jobs['retained-budget-pilot'].if
    .slice(3, -2)
    .replaceAll('needs.lifecycle-source', 'needs["lifecycle-source"]');
  for (const mode of ['full', 'scheduling', 'browser'])
    for (const build of ['', '123'])
      for (const result of ['success', 'skipped', 'failure', 'cancelled'])
        for (const cancelled of [false, true]) {
          const allowed = new Script(expression).runInNewContext({
            inputs: { focused_case: mode, application_build_run_id: build },
            needs: { 'lifecycle-source': { result } },
            cancelled: () => cancelled,
          });
          assert.equal(
            allowed,
            !cancelled &&
              ((mode === 'full' && !build && result === 'skipped') || (mode === 'scheduling' && result === 'success')),
          );
        }
  for (const corrupt of [
    (p) => {
      p.if = '${{ always() }}';
    },
    (p) => {
      step(p, 'Create disposable cluster').run = 'kind create cluster';
    },
    (p) => {
      step(p, 'Verify isolated hard-spread scheduling')['continue-on-error'] = true;
    },
    (p) => {
      step(p, 'Verify disposable cluster cleanup').if = 'success()';
    },
    (p) => {
      p.steps.at(-1).with.path = 'artifacts/**';
    },
  ]) {
    const invalid = structuredClone(measurement);
    corrupt(invalid.jobs['retained-budget-pilot']);
    assert.throws(() => assertSchedulingDiagnostic(invalid));
  }
});

test('full manual work retains its browser gate while recovery uses the same packaged lifecycle', () => {
  const measurement = readWorkflowConfiguration(
    new URL('../../.github/workflows/studio-server-retained-budget-pilot.yml', import.meta.url),
  ).workflow;
  assertRetainedAdmission(measurement, workflows.publisher);
  for (const change of [
    (m) => {
      checkout(m.jobs['retained-lifecycle-pilot']).with['fetch-depth'] = 1;
    },
    (m) => {
      checkout(m.jobs['retained-focused-pilot']).with['fetch-depth'] = 1;
    },
    (m) => {
      checkout(m.jobs['retained-focused-pilot']).if = 'false';
    },
    (m) => {
      step(m.jobs['retained-lifecycle-pilot'], 'Verify the mixed-version browser prerequisite').if = 'false';
    },
    (m) => {
      step(m.jobs['retained-focused-pilot'], 'Freeze and verify available diagnostic inputs')['continue-on-error'] =
        true;
    },
    (m) => {
      step(m.jobs['retained-focused-pilot'], 'Select the immutable diagnostic application').run =
        'yarn node scripts/ci/verify-retained-prerequisite.mjs recovery-application "$BUILD" candidate.json';
    },
    (m) => {
      const job = m.jobs['retained-lifecycle-pilot'];
      const gate = step(job, 'Verify the mixed-version browser prerequisite');
      job.steps.splice(job.steps.indexOf(gate), 1);
      job.steps.push(gate);
    },
    (m) => {
      step(m.jobs['retained-lifecycle-pilot'], 'Select the lifecycle application').run =
        'yarn node scripts/ci/verify-retained-prerequisite.mjs recovery-application "$BUILD" candidate.json';
    },
    (m) => {
      step(m.jobs['retained-lifecycle-pilot'], 'Verify lifecycle input images')['continue-on-error'] = true;
    },
    (m) => {
      m.jobs['retained-lifecycle-pilot'].env.FOCUSED_CASE = 'recovery';
    },
  ]) {
    const altered = structuredClone(measurement);
    change(altered);
    assert.throws(() => assertRetainedAdmission(altered, workflows.publisher));
  }
  const publication = structuredClone(workflows.publisher);
  publication.jobs.publish.needs = ['source-contracts'];
  assert.throws(() => assertRetainedAdmission(measurement, publication));
  for (const breakProof of [
    (p) => {
      removeStep(p.jobs.admission, 'Fetch selected application source');
    },
    (p) => {
      step(p.jobs.admission, 'Fetch selected application source').if = 'false';
    },
    (p) => {
      step(p.jobs.admission, 'Fetch selected application source')['continue-on-error'] = true;
    },
    (p) => {
      delete step(p.jobs.admission, 'Fetch selected application source')['timeout-minutes'];
    },
    (p) => {
      const fetch = step(p.jobs.admission, 'Fetch selected application source');
      fetch.run = fetch.run.replace('.source.sha', '.lineage.predecessor.sourceSha');
    },
    (p) => {
      const job = p.jobs.admission;
      const fetch = step(job, 'Fetch selected application source');
      removeStep(job, 'Fetch selected application source');
      job.steps.push(fetch);
    },
    (p) => {
      p.jobs['verify-repository'].needs = [];
    },
  ]) {
    const changed = structuredClone(workflows.publisher);
    breakProof(changed);
    assert.throws(() => assertRetainedAdmission(measurement, changed));
  }
});

test('recovery selects the packaged actor path instead of the single-release host path', () => {
  const measurement = readWorkflowConfiguration(
    new URL('../../.github/workflows/studio-server-retained-budget-pilot.yml', import.meta.url),
  ).workflow;
  const selected = (name, mode, build) =>
    new Script(measurement.jobs[name].if.slice(3, -2)).runInNewContext({
      inputs: { focused_case: mode, application_build_run_id: build },
    });
  for (const mode of ['full', 'idle', 'recovery', 'browser', 'scheduling'])
    for (const build of ['', '123']) {
      assert.equal(
        selected('retained-lifecycle-pilot', mode, build),
        mode === 'recovery' || (mode === 'full' && build !== ''),
      );
      assert.equal(selected('retained-focused-pilot', mode, build), ['idle', 'browser'].includes(mode));
    }
  const packaged = measurement.jobs['retained-lifecycle-pilot'];
  assert.match(step(packaged, 'Start the pilot clock').run, /\[\[ "\$BUILD" =~ \^\[1-9\]\[0-9\]\*\$ \]\]/);
  assert.match(
    step(packaged, 'Build an unpublished exact-source actor').run,
    /build-temporary-staging-actor\.mjs "\$GITHUB_SHA"/,
  );
  assert.match(step(packaged, 'Run the same compact lifecycle').run, /run-retained-lifecycle\.mjs pilot-run/);
  assert.match(step(packaged, 'Record a non-release pilot result').run, /run-retained-lifecycle\.mjs pilot-finalize/);
  assert.match(packaged.steps.at(-1).with.path, /candidate-release-manifest\.json\.recovery\.json/);
});

test('CI covers every standalone Kubernetes suite once and keeps partially checked files in full', () => {
  const file = (name) => 'deploy/studio-server/scripts/' + name + '.test.mjs';
  const command = file('deployment-command');
  const standalone = kubernetesContractTests({ platform: 'win32' });
  assert.ok(standalone.includes(command));
  assert.ok(
    rolloutSourceTests.includes(file('runtime-control-local')),
    'The fixture-only control checks run before compilation',
  );
  const actor = file('temporary-staging-actor');
  assert.ok(
    linuxHousekeepingTests.includes(actor) && standalone.includes(actor),
    'Exercise Linux and Windows actor behavior',
  );
  assert.deepEqual(
    kubernetesContractTests({ platform: 'win32', excludeDeploymentCommand: true }),
    standalone.filter((name) => name !== command),
  );
  for (const platform of ['linux', 'win32']) {
    const deployment = kubernetesContractTests({ ciDeploymentLane: true, platform });
    const required = [...rolloutSourceTests, ...nativeProviderTests, command, ...deployment];
    if (platform === 'linux') required.push(...linuxHousekeepingTests);
    assert.equal(new Set(required).size, required.length, 'A full suite runs twice on ' + platform);
    for (const name of standalone) assert.ok(required.includes(name), platform + ' lost ' + name);
    for (const name of ['maintenance-deployment-plan', 'runtime-upgrade-qualification']) {
      assert.ok(deployment.includes(file(name)), 'Early filtered cases cannot replace the full ' + name + ' suite');
    }
  }
  for (const name of [
    'backend-overlap-helm',
    'provider-tool-contracts',
    'reusable-staging',
    'ha-gke-availability',
    'execution-autoscaler-kubernetes',
  ]) {
    assert.ok(nativeProviderTests.includes(file(name)), name + ' requires the pinned native tools');
  }
});

test('shared tooling changes select standalone verification and keep release push triggers separate', () => {
  const desktop = ['developer-windows-release.yml', 'official-windows-release.yml'].map(
    (file) => readWorkflowConfiguration(new URL('../../.github/workflows/' + file, import.meta.url)).workflow,
  );
  for (const [file, imageBuild, desktopBuild] of [
    ['.github/workflows/studio-server-verification-jobs.yml', false, false],
    ['deploy/studio-server/scripts/actions/publish-qualification-images/action.yml', false, false],
    ['deploy/studio-server/images/janitor/Dockerfile', false, false],
    ['scripts/build-and-publish-qualification-images.mjs', false, false],
    ['scripts/qualification-image-publication.mjs', false, false],
    ['scripts/checks/check-ci-workflows.mjs', false, false],
    ['scripts/checks/check-rollout-entrypoints.mjs', false, false],
    ['scripts/ci/rollout-test-suites.mjs', false, false],
    ['.github/workflows/studio-server-images.yml', true, false],
    ['.github/actions/build-cache-runtime/runtime.cjs', true, true],
  ]) {
    assert.equal(classifyChangedPaths([file]).studioServer, true, file);
    assert.equal(selectsPushPath(workflows.images, file), imageBuild, 'Build Images: ' + file);
    for (const release of desktop)
      assert.equal(selectsPushPath(release, file), desktopBuild, release.name + ': ' + file);
  }
});

test('application build inputs and mandatory evidence select verification and require fresh image builds', () => {
  for (const file of [
    '.dockerignore',
    'tsconfig.base.json',
    'scripts/checks/check-package-manager.mjs',
    'scripts/ci-timing.mjs',
    'packages/cli/package.json',
    'packages/docs/package.json',
    'deploy/studio-server/scripts/lib/kubernetes-response-error.mjs',
    'scripts/ci/scan-container-images.mjs',
    'scripts/ci/verify-container-scan.mjs',
    'scripts/ci/ha-candidate-admission.mjs',
    'scripts/ci/ha-scenario-run.mjs',
    'deploy/studio-server/scripts/kind-retained-budget.mjs',
    'scripts/ci/install-native-provider-tools.sh',
  ]) {
    assert.equal(selectsPushPath(workflows.images, file), true, 'Build Images: ' + file);
    assert.equal(classifyChangedPaths([file]).studioServer, true, 'Verify Studio Server: ' + file);
    assert.equal(isToolingOnlyPath(file), false, 'Application images cannot be reused across a change to ' + file);
  }
  for (const file of ['packages/cli/src/index.ts', 'packages/docs/docs/intro.md'])
    assert.equal(selectsPushPath(workflows.images, file), false, file);
});

test('candidate CI has no broad cluster journey or unearned HA certificate', () => {
  assertEarlyHaPolicy(workflows.images);
  for (const change of [
    (w) => {
      w.jobs['managed-kubernetes-upgrade'] = {};
    },
    (w) => {
      step(w.jobs['promote-images'], 'Download component integration evidence').if = 'false';
    },
    (w) => {
      step(w.jobs['promote-images'], 'Download component integration evidence').with.name = 'latest';
    },
    (w) => {
      step(w.jobs['promote-images'], 'Attest promoted release manifest').run += '\n --ha-evidence fake.json';
    },
  ]) {
    const altered = structuredClone(workflows.images);
    change(altered);
    assert.throws(() => assertEarlyHaPolicy(altered));
  }
});

test('each provider job must pin Helm before credentials and stop if selection fails', () => {
  const workflow = {
    jobs: Object.fromEntries(
      ['qualified', 'deploy'].map((name) => [
        name,
        {
          steps: [
            { run: 'corepack yarn studio-server:setup:k8s-tools --github-env', 'timeout-minutes': 2 },
            { uses: 'google-github-actions/auth@fixture' },
          ],
        },
      ]),
    ),
  };
  assert.doesNotThrow(() => assertPinnedProviderHelm(workflow));
  for (const name of ['qualified', 'deploy']) {
    for (const change of [
      (s) => s.reverse(),
      (s) => s.shift(),
      (s) => {
        s[0].if = 'false';
      },
      (s) => {
        s[0]['continue-on-error'] = true;
      },
    ]) {
      const broken = structuredClone(workflow);
      change(broken.jobs[name].steps);
      assert.throws(() => assertPinnedProviderHelm(broken));
    }
  }
});

const migrationFixture = () => structuredClone(workflows.work);

test('the complete migration fixture remains parallel and required after verified compilation', () => {
  assert.doesNotThrow(() => assertParallelMigrationVerification(migrationFixture()));
});

test('migration coverage cannot be skipped, filtered, duplicated, serialized or allowed to fail', () => {
  for (const mutate of [
    (w) => {
      delete w.jobs['deployment-contracts'].needs;
    },
    (w) => {
      w.jobs['deployment-contracts'].strategy.matrix.lane.splice(1, 1);
    },
    (w) => {
      w.jobs['deployment-contracts'].strategy['max-parallel'] = 3;
    },
    (w) => {
      w.jobs['deployment-contracts'].strategy['fail-fast'] = true;
    },
    (w) => {
      w.jobs['deployment-contracts']['continue-on-error'] = true;
    },
    (w) => {
      step(w.jobs['deployment-contracts'], 'Verify compiled migration runtime').if = 'false';
    },
    (w) => {
      w.jobs['deployment-contracts'].steps.reverse();
    },
    (w) => {
      step(w.jobs['deployment-contracts'], 'Verify VM-to-managed copy, retry, and exact readback').if =
        "matrix.lane == 'managed'";
    },
    (w) => {
      step(w.jobs['deployment-contracts'], 'Verify VM-to-managed copy, retry, and exact readback')[
        'continue-on-error'
      ] = true;
    },
    (w) => {
      step(w.jobs['deployment-contracts'], 'Verify VM-to-managed copy, retry, and exact readback').run +=
        ' --supervised-restore-only';
    },
    (w) => {
      w.jobs['deployment-contracts'].steps.push({ run: 'yarn workspace api run test:migration-managed' });
    },
  ]) {
    const workflow = migrationFixture();
    mutate(workflow);
    assert.throws(() => assertParallelMigrationVerification(workflow), String(mutate));
  }
});

test('required release dependencies accept equivalent YAML list and mapping forms', () => {
  const f = fixture();
  f.images.jobs['build-and-push'].needs = ['source-contracts'];
  const check = f.work.jobs.verify.steps[0];
  check.env = Object.fromEntries(Object.entries(check.env).reverse());
  assertFastReleasePolicy(f);
});

test('standalone verification accepts only the two classified outcomes', () => {
  const decision = new Script(workflows.verify.jobs.verify.steps[0].run);
  const statuses = ['success', 'skipped', 'failure', 'cancelled', ''];
  const run = (classResult, relevant, source, work) =>
    decision.runInNewContext({
      process: {
        env: {
          CLASSIFICATION_RESULT: classResult,
          RELEVANT: relevant,
          SOURCE_RESULT: source,
          VERIFICATION_RESULT: work,
        },
      },
    });
  for (const [relevant, expected] of [
    ['true', 'success'],
    ['false', 'skipped'],
  ]) {
    run('success', relevant, expected, expected);
    for (const status of statuses) {
      if (status !== expected) {
        assert.throws(() => run('success', relevant, status, expected), /Verification incomplete/);
        assert.throws(() => run('success', relevant, expected, status), /Verification incomplete/);
      }
      if (status !== 'success')
        assert.throws(() => run(status, relevant, expected, expected), /Verification incomplete/);
    }
  }
  for (const invalid of ['', 'unknown'])
    assert.throws(() => run('success', invalid, 'skipped', 'skipped'), /Verification incomplete/);
});

test('critical-path timing runs at the last verification job and cannot change its result', () => {
  for (const [gate, condition] of [[workflows.verify.jobs.verify, '${{ !cancelled() }}']]) {
    const decision = gate.steps[0];
    const fetch = gate.steps.find((s) => s.id === 'timing_checkout');
    const report = gate.steps.find((s) => /Report .*verification critical path/.test(s.name ?? ''));
    assert.equal(decision['continue-on-error'], undefined);
    assert.match(fetch.uses, /^actions\/checkout@[a-f0-9]{40}$/);
    assert.equal(fetch.if, condition);
    assert.equal(fetch.id, 'timing_checkout');
    assert.deepEqual(fetch.with, {
      'persist-credentials': false,
      'sparse-checkout': 'scripts/ci/job-timing.mjs',
      'sparse-checkout-cone-mode': false,
    });
    assert.equal(report.if, "${{ !cancelled() && steps.timing_checkout.outcome == 'success' }}");
    assert.match(report.run, /--jq \.run_started_at[\s\S]+job-timing\.mjs finish-at/);
    for (const optional of [fetch, report]) {
      assert.equal(optional['continue-on-error'], true);
      assert.ok(optional['timeout-minutes'] > 0 && optional['timeout-minutes'] <= 2);
    }
  }
  const gate = workflows.work.jobs.verify;
  const fetches = gate.steps.filter((s) => s.uses?.startsWith('actions/checkout@'));
  assert.equal(fetches.length, 1);
  assert.equal(fetches[0].id, 'receipt_checkout');
  assert.deepEqual(fetches[0].with, { 'persist-credentials': false });
  const report = step(gate, 'Report Studio Server verification critical path');
  assert.equal(
    report.if,
    "${{ !cancelled() && inputs.report_critical_path && steps.receipt_checkout.outcome == 'success' }}",
  );
  assert.equal(report['continue-on-error'], true);
  assert.equal(report['timeout-minutes'], 1);
  assert.match(report.run, /--jq \.run_started_at[\s\S]+job-timing\.mjs finish-at/);
});

test('shared verification rejects replacing local action source before post-job cleanup', () => {
  for (const jobId of ['verify', 'web-tests']) {
    const f = fixture();
    f.work.jobs[jobId].steps.push({
      uses: 'actions/checkout@' + 'a'.repeat(40),
      with: { 'sparse-checkout': 'scripts/ci/job-timing.mjs', 'sparse-checkout-cone-mode': false },
    });
    assert.throws(() => assertFastReleasePolicy(f), /Post-job local action source must survive/);
  }
});

test('an image release cannot skip source, bypass the guarded publisher or promote without HA', () => {
  for (const mutate of [
    (f) => {
      delete f.images.jobs['qualification-actor'].needs;
    },
    (f) => {
      delete f.images.jobs['verify-repository'].needs;
    },
    (f) => {
      f.images.jobs['qualification-actor'].if = 'always()';
    },
    (f) => {
      f.source.jobs.source.if = 'false';
    },
    (f) => {
      step(f.source.jobs.source, 'Verify rollout source before expensive work')['continue-on-error'] = true;
    },
    (f) => {
      step(f.publishAction.runs, 'Build exact source, verify archives, scan and publish immutable images').if = 'false';
    },
    (f) => {
      f.images.jobs['source-contracts'].if = 'false';
    },
    (f) => {
      f.images.jobs['qualification-actor'].concurrency = undefined;
    },
    (f) => {
      f.publisher.jobs.publish.steps[1].with.application_build_run_id = '';
    },
    (f) => {
      f.images.jobs['promote-images'].if += " || needs.managed-kubernetes-release-gate.result == 'skipped'";
    },
  ]) {
    const f = fixture();
    mutate(f);
    assert.throws(() => assertFastReleasePolicy(f), String(mutate));
  }
});

test('only guarded callers may invoke shared work, with one source check on each entry path', () => {
  const ha = '.github/workflows/studio-server-ha-scenario.yml';
  const owners = new Map([
    ['.github/workflows/studio-server-images.yml', workflows.images],
    ['.github/workflows/studio-server-verification-jobs.yml', workflows.work],
    [ha, workflows.reusable],
    ['.github/workflows/studio-server-actor-recovery.yml', workflows.recovery],
    ['.github/workflows/studio-server-kubernetes-adapters.yml', workflows.adapters],
    ['.github/workflows/studio-server-finalize-tooling.yml', workflows.finalizer],
    ['.github/workflows/studio-server-verify.yml', workflows.verify],
    ['.github/workflows/studio-server-publish-qualification-images.yml', workflows.publisher],
  ]);
  assert.doesNotThrow(() => assertSharedCallers(owners));
  for (const extra of [
    { jobs: { bypass: { uses: workflows.verify.jobs['full-verification'].uses } } },
    { runs: { steps: [workflows.publisher.jobs.publish.steps[1]] } },
  ])
    assert.throws(() => assertSharedCallers(new Map([...owners, ['other/action.yml', extra]])), /Unexpected callers/);
  const nested = structuredClone(owners);
  nested.get('.github/workflows/studio-server-kubernetes-adapters.yml').jobs.unnecessary = {
    uses: './.github/workflows/studio-server-source-contracts.yml',
  };
  assert.throws(() => assertSharedCallers(nested), /Exactly one direct source check/);
  const crossRevision = structuredClone(owners);
  crossRevision.get('.github/workflows/studio-server-images.yml').jobs['source-contracts'].uses =
    'valerypopoff/rivet2.0/.github/workflows/studio-server-source-contracts.yml@main';
  assert.throws(() => assertSharedCallers(crossRevision), /checked-out commit/);
  const otherAction = {
    runs: { steps: [{ uses: './deploy/studio-server/scripts/./actions/publish-qualification-images' }] },
  };
  assert.throws(
    () => assertSharedCallers(new Map([...owners, ['other/action.yml', otherAction]])),
    /checked-out commit/,
  );
});

test('the source suite cannot be repeated inside its job or multiplied by a matrix', () => {
  for (const mutate of [
    (f) => (f.images.jobs['source-contracts'].strategy = { matrix: { copy: [1, 2] } }),
    (f) => (f.source.jobs.source.strategy = { matrix: { copy: [1, 2] } }),
    (f) => f.source.jobs.source.steps.push(step(f.source.jobs.source, 'Verify rollout source before expensive work')),
  ]) {
    const f = fixture();
    mutate(f);
    assert.throws(() => assertFastReleasePolicy(f), /repeat|exactly once/);
  }
});

test('formatting cannot be skipped, deferred until after tests, or duplicated in Build', () => {
  const name = 'Verify formatting before expensive work';
  for (const mutate of [
    (f) => removeStep(f.source.jobs.source, name),
    (f) => {
      step(f.source.jobs.source, name).if = 'false';
    },
    (f) => {
      step(f.source.jobs.source, name)['continue-on-error'] = true;
    },
    (f) => {
      const job = f.source.jobs.source;
      const formatting = step(job, name);
      removeStep(job, name);
      job.steps.push(formatting);
    },
    (f) => f.build.jobs['static-validation'].steps.push({ name: 'Prettier', run: 'yarn prettier:check' }),
  ]) {
    const f = fixture();
    mutate(f);
    assert.throws(() => assertFastReleasePolicy(f), /Formatting|formatting/);
  }
});

test('cold checkout allowance stays distinct from stalled transfers and the source job deadline', () => {
  for (const mutate of [
    (job) => {
      job['timeout-minutes'] = 5;
    },
    (job) => {
      checkout(job)['timeout-minutes'] = 2;
    },
    (job) => {
      delete checkout(job).env.GIT_HTTP_LOW_SPEED_TIME;
    },
    (job) => {
      checkout(job).env.GIT_HTTP_LOW_SPEED_LIMIT = '0';
    },
  ]) {
    const f = fixture();
    mutate(f.source.jobs.source);
    assert.throws(() => assertFastReleasePolicy(f));
  }
});

test('source acquisition keeps the complete shallow tree in the retried fetch', () => {
  for (const settings of [
    { filter: 'blob:none' },
    { 'sparse-checkout': '/*' },
    { 'sparse-checkout-cone-mode': false },
    { 'fetch-depth': 0 },
    { 'persist-credentials': true },
    { ref: 'develop' },
  ]) {
    const f = fixture();
    Object.assign(checkout(f.source.jobs.source).with, settings);
    assert.throws(() => assertFastReleasePolicy(f), /complete shallow tree/);
  }
});

test('failed, skipped or cancelled prerequisites cannot be bypassed by permissive conditions', () => {
  for (const condition of ['always()', 'failure()', 'cancelled()']) {
    for (const [workflow, job] of [
      ['images', 'build-and-push'],
      ['images', 'kubernetes-adapters'],
      ['verify', 'full-verification'],
    ]) {
      const f = fixture();
      f[workflow].jobs[job].if = condition;
      assert.throws(() => assertFastReleasePolicy(f));
    }
  }
});

test('native preparation checks cannot be removed, skipped or allowed to fail', () => {
  const native = 'Verify packaged provider preparation and cleanup before expensive work';
  const tools = 'Install native provider test tools';
  for (const mutate of [
    (job) => removeStep(job, native),
    (job) => job.steps.push(step(job, native)),
    (job) => {
      step(job, native).if = 'false';
    },
    (job) => {
      step(job, native)['continue-on-error'] = true;
    },
    (job) => {
      step(job, tools).env.KUBECTL_VERSION = 'latest';
    },
    (job) => {
      step(job, tools).run = 'download without checksums';
    },
    (job) => {
      step(job, tools).run = 'sha256sum -c -';
    },
  ]) {
    const f = fixture();
    mutate(f.source.jobs.source);
    assert.throws(() => assertFastReleasePolicy(f));
  }
});
test('removing source/scan barriers, losing cleanup or reserializing expensive work is rejected', () => {
  for (const mutate of [
    (f) => (f.images.jobs['build-and-push'].needs = []),
    (f) => (f.images.jobs['build-and-push']['continue-on-error'] = true),
    (f) => (f.publisher.jobs.publish.needs = []),
    (f) => (step(f.publishAction.runs, 'Configure cache builder with classic-store output').with.driver = 'docker'),
    (f) => (f.images.jobs['kubernetes-adapters'].needs = []),
    (f) => (f.images.jobs['build-and-push'].needs = ['source-contracts', 'verify-repository']),
    (f) => delete step(f.verify.jobs.verify, 'Require the classified verification result').env.SOURCE_RESULT,
  ]) {
    const f = fixture();
    mutate(f);
    assert.throws(() => assertFastReleasePolicy(f));
  }
});

test('deployment command coverage and failure results are mandatory after splitting the jobs', () => {
  for (const mutate of [
    (f) => (f.work.jobs['deployment-command-tests'].needs = ['build-studio-server']),
    (f) => (f.work.jobs['deployment-command-tests'].if = 'false'),
    (f) => (f.work.jobs['deployment-command-tests']['continue-on-error'] = true),
    (f) => (step(f.work.jobs['deployment-command-tests'], 'Run deployment command journeys').if = 'false'),
    (f) =>
      (step(f.work.jobs['deployment-command-tests'], 'Run deployment command journeys')['continue-on-error'] = true),
    (f) =>
      (step(f.work.jobs['deployment-command-tests'], 'Run deployment command journeys').run +=
        ' --test-name-pattern=smoke'),
    (f) => (f.work.jobs.verify.needs = ['source-contracts']),
    (f) => (f.work.jobs.verify.if = 'success()'),
    (f) => (f.work.jobs.verify.steps[0].shell = 'sh'),
    (f) => (f.work.jobs.verify.steps[0]['continue-on-error'] = true),
    (f) => delete step(f.work.jobs.verify, 'Require every applicable Studio Server gate').env.DEPLOYMENT_COMMAND_RESULT,
    (f) =>
      (step(f.work.jobs.verify, 'Require every applicable Studio Server gate').run = 'test "$SOURCE_RESULT" = success'),
  ]) {
    const f = fixture();
    mutate(f);
    assert.throws(() => assertFastReleasePolicy(f));
  }
});

test('early image scans remain mandatory and their evidence must match the final manifest', () => {
  for (const mutate of [
    (f) => removeStep(f.images.jobs['build-and-push'], 'Scan every published architecture immediately'),
    (f) => {
      step(f.images.jobs['build-and-push'], 'Scan every published architecture immediately').if = 'false';
    },
    (f) => {
      step(f.images.jobs['build-and-push'], 'Scan every published architecture immediately')['continue-on-error'] =
        true;
    },
    (f) => {
      step(f.images.jobs['scan-images'], 'Verify every scanned digest and architecture').if = 'false';
    },
    (f) => {
      step(f.images.jobs['scan-images'], 'Verify every scanned digest and architecture')['continue-on-error'] = true;
    },
    (f) => {
      step(f.images.jobs['scan-images'], 'Verify every scanned digest and architecture').run = 'echo passed';
    },
    (f) => {
      step(f.images.jobs['scan-images'], 'Download component scan evidence').with.name = 'previous-run';
    },
  ]) {
    const f = fixture();
    mutate(f);
    assert.throws(() => assertFastReleasePolicy(f));
  }
});
