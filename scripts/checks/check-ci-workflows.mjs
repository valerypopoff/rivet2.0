import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { parseDocument } from 'yaml';
import { imagePlatforms, nginxImage, runtimeNodeImage, esbuildCompilerImage } from '../ci/scan-container-images.mjs';
import { browserCiEndpoint } from '../ci/verify-browser-environment.mjs';
import { ACTIONS_QUALIFICATION_MAX_SECONDS } from '../../deploy/studio-server/scripts/lib/runtime-qualification-execution.mjs';
import {
  assertFastReleasePolicy,
  assertRecoveryProofJoin,
  assertSharedCallers,
  assertEarlyHaPolicy,
  assertParallelMigrationVerification,
  assertPinnedProviderHelm,
  readWorkflowConfiguration,
  selectsPushPath,
} from '../ci/release-workflow-policy.mjs';

const rootDir = process.cwd();

function read(relativePath) {
  return fs.readFileSync(path.join(rootDir, relativePath), 'utf8');
}

const parsedWorkflows = new Map();
function parseWorkflow(relativePath) {
  if (!parsedWorkflows.has(relativePath))
    parsedWorkflows.set(relativePath, readWorkflowConfiguration(path.join(rootDir, relativePath)));
  return parsedWorkflows.get(relativePath);
}

function asArray(value) {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function assertIncludesAll(actual, expected, label) {
  for (const value of expected) {
    assert.ok(actual.includes(value), `${label} must include ${value}.`);
  }
}

function findStep(job, name, label) {
  const step = job.steps?.find((candidate) => candidate.name === name);
  assert.ok(step, `${label} must contain a ${JSON.stringify(name)} step.`);
  return step;
}

function findActionStep(job, uses, label) {
  const step = job.steps?.find((candidate) => candidate.uses === uses);
  assert.ok(step, `${label} must use ${JSON.stringify(uses)}.`);
  return step;
}

const build = parseWorkflow('.github/workflows/build.yml');
const runtimeQualification = parseWorkflow('.github/workflows/studio-server-runtime-qualification.yml').workflow;
assert.deepEqual(Object.keys(runtimeQualification.on).sort(), ['workflow_call', 'workflow_dispatch']);
assert.deepEqual(runtimeQualification.permissions, { actions: 'read', contents: 'read', packages: 'write' });
assert.equal(runtimeQualification.concurrency.group, 'build-images-${{ github.ref }}');
assert.equal(runtimeQualification.concurrency['cancel-in-progress'], false);
assert.equal(runtimeQualification.jobs.publish.if, "${{ github.ref == 'refs/heads/main' }}");
assert.equal(runtimeQualification.jobs.publish.environment, 'rivet-managed-staging');
assert.ok(runtimeQualification.jobs.publish.steps.every((s) => !s.uses || /@[a-f0-9]{40}$/.test(s.uses)));
const qualificationCommands = runtimeQualification.jobs.publish.steps.map((s) => s.run ?? '').join('\n');
assert.doesNotMatch(qualificationCommands, /\bgcloud\b|\bkubectl\b|\bhelm\b|docker build\b/);
assert.ok(
  qualificationCommands.indexOf('verify-pointer') < qualificationCommands.indexOf('release-manifest-oci.mjs push'),
);
assert.ok(qualificationCommands.includes('verify-published'));
assert.equal(
  runtimeQualification.on.workflow_call.outputs.manifest_digest.value,
  '${{ jobs.publish.outputs.manifest_digest }}',
);
const automaticQualification = parseWorkflow('.github/workflows/studio-server-qualify-release.yml').workflow;
assertPinnedProviderHelm(automaticQualification);
const qualificationPublisher = parseWorkflow(
  '.github/workflows/studio-server-publish-qualification-images.yml',
).workflow;
assert.deepEqual(Object.keys(qualificationPublisher.on).sort(), ['workflow_call', 'workflow_dispatch']);
assert.deepEqual(qualificationPublisher.permissions, { actions: 'read', contents: 'read', packages: 'write' });
assert.equal(qualificationPublisher.concurrency['cancel-in-progress'], false);
assert.equal(qualificationPublisher.jobs.publish.if, "${{ github.ref == 'refs/heads/main' }}");
assert.equal(qualificationPublisher.jobs.publish['runs-on'], 'ubuntu-latest');
assert.equal(qualificationPublisher.jobs.publish.permissions?.['id-token'], undefined);
assert.equal(qualificationPublisher.on.workflow_dispatch.inputs.application_build_run_id.type, 'string');
const publishAction = parseWorkflow(
  'deploy/studio-server/scripts/actions/publish-qualification-images/action.yml',
).workflow;
const toolingPreflight = publishAction.runs.steps.find((s) =>
  s.run?.includes('execute-runtime-qualification.mjs validate-application-reuse'),
);
assert.equal(toolingPreflight.if, "${{ inputs.application_build_run_id != '' }}");
assert.ok(
  publishAction.runs.steps.indexOf(toolingPreflight) <
    publishAction.runs.steps.findIndex((s) => s.run?.includes('build-and-publish-qualification-images.mjs')),
);
assert.ok(
  publishAction.runs.steps.every(
    (s) => !s.uses || s.uses === './.github/actions/build-cache-runtime' || /@[a-f0-9]{40}$/.test(s.uses),
  ),
);
assert.deepEqual(Object.keys(automaticQualification.on), ['workflow_dispatch']);
assert.deepEqual(Object.keys(automaticQualification.on.workflow_dispatch.inputs), [
  'build_run_id',
  'tooling_run_id',
  'approved_release_digest',
  'deploy_production',
  'qualification_cleanup_deadline',
  'qualification_only',
  'sizing_requests',
  'qualified_publication_run_id',
  'recovered_operation_uri',
  'recovered_operation_sha256',
  'production_preflight_only',
  'staging_quota_only',
]);
const quotaProbe = automaticQualification.jobs['staging-quota'];
const approvedReleaseInput = '${{ inputs.approved_release_digest }}';
assert.equal(automaticQualification.on.workflow_dispatch.inputs.approved_release_digest.default, '');
assert.equal(automaticQualification.env.RIVET_APPROVED_RELEASE_DIGEST, approvedReleaseInput);
assert.equal(automaticQualification.jobs.publish.with.approved_release_digest, approvedReleaseInput);
assert.equal(runtimeQualification.on.workflow_call.inputs.approved_release_digest.default, '');
assert.equal(runtimeQualification.jobs.publish.env.RIVET_APPROVED_RELEASE_DIGEST, approvedReleaseInput);
const publicationTooling = runtimeQualification.jobs.publish.steps.find(
  (step) => step.name === 'Download selected tooling publication',
);
assert.equal(publicationTooling.if, "${{ inputs.tooling_run_id != '' || inputs.approved_release_digest != '' }}");
assert.equal(publicationTooling.with['run-id'], '${{ inputs.tooling_run_id || inputs.build_run_id }}');
assert.match(quotaProbe.steps[0].env.VALID, /inputs\.approved_release_digest == ''/);
assert.equal(quotaProbe.if, '${{ inputs.staging_quota_only }}');
assert.equal(quotaProbe.environment, 'rivet-managed-staging');
assert.deepEqual(quotaProbe.permissions, { contents: 'read', 'id-token': 'write' });
assert.match(quotaProbe.steps[0].env.VALID, /!inputs\.deploy_production/);
assert.match(
  quotaProbe.steps.at(-1).run,
  /gcloud compute regions describe europe-central2 --project=wartime-storyteller/,
);
assert.match(automaticQualification.jobs.deploy.if, /!inputs\.staging_quota_only/);
assert.equal(automaticQualification.concurrency['cancel-in-progress'], false);
assert.equal(
  automaticQualification.jobs.built.if,
  "${{ !inputs.staging_quota_only && (inputs.qualified_publication_run_id == '' || inputs.qualification_only) }}",
);
assert.equal(automaticQualification.jobs.qualified.if, "${{ inputs.qualified_publication_run_id == '' }}");
assert.equal(automaticQualification.jobs.built.steps[0].run, 'test "$GITHUB_REF" = refs/heads/main');
assert.equal(automaticQualification.jobs.built.environment, 'rivet-managed-staging');
assert.deepEqual(automaticQualification.jobs.built.permissions, {
  actions: 'read',
  contents: 'read',
  packages: 'read',
});
assert.equal(
  automaticQualification.jobs.built.env.RIVET_AUTOMATED_QUALIFICATION_ENABLED,
  '${{ vars.RIVET_AUTOMATED_QUALIFICATION_ENABLED }}',
);
assert.equal(automaticQualification.jobs.qualified.environment, 'rivet-managed-staging');
assert.equal(automaticQualification.jobs.qualified['runs-on'], 'ubuntu-latest');
assert.equal(automaticQualification.jobs.qualified.permissions['id-token'], 'write');
assert.equal(automaticQualification.jobs.qualified.env.RIVET_QUALIFICATION_ENVIRONMENT_MODE, 'reusable-cluster');
assert.equal(automaticQualification.on.workflow_dispatch.inputs.deploy_production.type, 'boolean');
assert.equal(automaticQualification.on.workflow_dispatch.inputs.deploy_production.default, true);
assert.deepEqual(automaticQualification.on.workflow_dispatch.inputs.qualification_only, {
  description:
    'Run normal staging qualification and cleanup without publishing or deploying. Requires deploy_production=false.',
  type: 'boolean',
  default: false,
});
assert.equal(automaticQualification.env.RIVET_QUALIFICATION_ONLY, '${{ inputs.qualification_only }}');
const releaseModeCheck = automaticQualification.jobs.built.steps.findIndex((s) =>
  s.run?.endsWith('execute-runtime-qualification.mjs validate-mode'),
);
assert.ok(
  releaseModeCheck > 0 &&
    releaseModeCheck <
      automaticQualification.jobs.built.steps.findIndex((s) =>
        s.run?.endsWith('execute-runtime-qualification.mjs validate-run-id'),
      ),
  'Reject contradictory qualification-only inputs before artifacts or cloud access',
);
assert.equal(automaticQualification.jobs.qualified.needs, 'built');
assert.equal(automaticQualification.on.workflow_dispatch.inputs.tooling_run_id.default, '');
assert.equal(automaticQualification.jobs.built.env.TOOLING_RUN_ID, '${{ inputs.tooling_run_id }}');
assert.equal(automaticQualification.jobs.qualified.env.TOOLING_RUN_ID, '${{ inputs.tooling_run_id }}');
const selectedTooling = automaticQualification.jobs.qualified.steps.find((s) =>
  s.with?.name?.startsWith('qualification-image-publication-'),
);
assert.equal(selectedTooling.with['run-id'], '${{ needs.built.outputs.tooling_run_id }}');
assert.equal(
  selectedTooling.with.name,
  'qualification-image-publication-${{ needs.built.outputs.tooling_run_id }}-${{ needs.built.outputs.tooling_run_attempt }}',
);
assert.equal(automaticQualification.jobs.publish.with.tooling_run_id, '${{ inputs.tooling_run_id }}');
assert.equal(
  automaticQualification.jobs.qualified['timeout-minutes'],
  ACTIONS_QUALIFICATION_MAX_SECONDS / 60 + 60 + 30,
);
const qualifiedSteps = automaticQualification.jobs.qualified.steps;
const windowCheck = qualifiedSteps.findIndex((s) =>
  s.run?.endsWith('execute-runtime-qualification.mjs validate-window'),
);
const googleAuth = qualifiedSteps.findIndex((s) => s.uses?.startsWith('google-github-actions/auth@'));
for (const [job, command, auth] of [
  [automaticQualification.jobs.built, 'execute-runtime-qualification.mjs validate-tooling', 'docker/login-action@'],
  [
    automaticQualification.jobs.qualified,
    'execute-runtime-qualification.mjs validate-tooling',
    'google-github-actions/auth@',
  ],
  [runtimeQualification.jobs.publish, 'prepare-runtime-qualification.mjs prepare', 'docker/login-action@'],
]) {
  const check = job.steps.findIndex((s) => s.run?.endsWith(command));
  const login = job.steps.findIndex((s) => s.uses?.startsWith(auth));
  assert.ok(check >= 0 && check < login, 'Verify the approved release before registry or cloud access: ' + command);
  assert.equal(job.steps[check].if, undefined);
  assert.ok(!job.steps[check]['continue-on-error']);
}
assert.ok(windowCheck >= 0 && windowCheck < googleAuth, 'Validate qualification window before cloud credentials');
const prepareSetup = qualifiedSteps.findIndex((s) => s.id === 'prepare');
const inspectSetup = qualifiedSteps.findIndex((s) => s.id === 'inspect');
const executeOperation = qualifiedSteps.findIndex((s) => s.id === 'execute');
const closeSetup = qualifiedSteps.findIndex((s) => s.run?.endsWith('prepare-hosted-release.mjs cleanup-staging-setup'));
assert.ok(
  googleAuth < prepareSetup &&
    prepareSetup < inspectSetup &&
    inspectSetup < executeOperation &&
    executeOperation < closeSetup,
);
assert.equal(
  qualifiedSteps[closeSetup].if,
  "${{ always() && ((steps.execute.outcome == 'skipped' && (steps.prepare.outcome == 'failure' || steps.inspect.outcome == 'failure')) || " +
    "(steps.execute.outcome == 'failure' && steps.execute.outputs.staging_work_not_started == 'true')) }}",
  'Only failed pre-operation setup may use setup lock closure',
);
assert.equal(qualifiedSteps[closeSetup]['timeout-minutes'], 10);
for (const job of [automaticQualification.jobs.qualified, automaticQualification.jobs.deploy]) {
  const prepare = job.steps.find((s) => s.run?.match(/prepare-hosted-release\.mjs (staging|production)$/));
  assert.equal(
    prepare?.env?.RIVET_DEPLOYMENT_CONFIGURATION,
    '${{ secrets.RIVET_DEPLOYMENT_CONFIGURATION }}',
    'Deployment configuration must be an environment secret; Actions logs plaintext variables before execution',
  );
}
for (const artifactPath of ['artifacts/automated-runtime-qualification', 'artifacts/qualification-image-publication']) {
  const download = qualifiedSteps.findIndex(
    (s) => s.uses?.startsWith('actions/download-artifact@') && s.with?.path === artifactPath,
  );
  assert.ok(
    download >= 0 && download < googleAuth,
    'Download required release inputs before credentials or shared staging setup',
  );
}
assert.equal(automaticQualification.jobs.deploy['timeout-minutes'], 90);
assert.equal(automaticQualification.jobs.publish.needs, 'qualified');
assert.equal(automaticQualification.jobs.publish.uses, './.github/workflows/studio-server-runtime-qualification.yml');
assert.equal(automaticQualification.jobs.publish.with.use_qualification_artifact, true);
assert.equal(
  automaticQualification.jobs.qualified.outputs,
  undefined,
  'Do not transport declarations as secret-filtered job outputs',
);
assert.equal(automaticQualification.jobs.publish.with.runtime_control_declaration, undefined);
assert.equal(automaticQualification.jobs.publish.with.runtime_autoscaling_declaration, undefined);
const declarationArtifact = runtimeQualification.jobs.publish.steps.find(
  (s) => s.name === "Download this run's successful staging result",
);
assert.equal(declarationArtifact?.if, '${{ inputs.use_qualification_artifact }}');
assert.equal(declarationArtifact?.with?.name, 'qualification-result-${{ github.run_id }}-${{ github.run_attempt }}');
assert.equal(declarationArtifact?.with?.path, 'artifacts/runtime-qualification-publication/staging-result');
assert.equal(declarationArtifact?.with?.['run-id'], undefined, 'Artifact handoff must stay within this run');
assert.equal(declarationArtifact?.with?.repository, undefined);
assert.equal(runtimeQualification.on.workflow_call.inputs.use_qualification_artifact.type, 'boolean');
assert.equal(runtimeQualification.on.workflow_call.inputs.use_qualification_artifact.default, false);
const declarationBinding = runtimeQualification.jobs.publish.steps.find((s) => s.id === 'qualification');
assert.equal(
  declarationBinding.env.RUNTIME_QUALIFICATION_ARTIFACT,
  "${{ inputs.use_qualification_artifact && 'true' || 'false' }}",
);
assert.ok(
  runtimeQualification.jobs.publish.steps.indexOf(declarationArtifact) <
    runtimeQualification.jobs.publish.steps.indexOf(declarationBinding),
);
assert.deepEqual(automaticQualification.jobs.deploy.needs, ['qualified', 'publish']);
assert.equal(automaticQualification.jobs.preflight, undefined);
assert.match(automaticQualification.jobs.deploy.if, /!cancelled\(\)/);
assert.match(automaticQualification.jobs.deploy.if, /!inputs\.qualification_only &&/);
assert.match(
  automaticQualification.jobs.deploy.if,
  /qualified_publication_run_id != '' && needs\.qualified\.result == 'skipped' && needs\.publish\.result == 'skipped'/,
);
assert.match(
  automaticQualification.jobs.deploy.if,
  /qualified_publication_run_id == '' && inputs\.deploy_production && inputs\.sizing_requests == '' && needs\.qualified\.result == 'success' && needs\.publish\.result == 'success'/,
);
assert.equal(
  automaticQualification.jobs.publish.if,
  "${{ !inputs.qualification_only && inputs.qualified_publication_run_id == '' && inputs.sizing_requests == '' }}",
);
assert.equal(automaticQualification.on.workflow_dispatch.inputs.build_run_id.required, undefined);
const productionSteps = automaticQualification.jobs.deploy.steps;
assert.equal(automaticQualification.on.workflow_dispatch.inputs.production_preflight_only.default, false);
assert.equal(
  automaticQualification.jobs.deploy.env.QUALIFIED_PREFLIGHT_ONLY,
  '${{ inputs.production_preflight_only }}',
);
assert.ok(
  automaticQualification.jobs.built.steps.some(
    (step) =>
      step.env?.QUALIFIED_PREFLIGHT_ONLY === '${{ inputs.production_preflight_only }}' &&
      step.run.includes('test "$QUALIFIED_PREFLIGHT_ONLY" != true'),
  ),
);
const resolveQualified = productionSteps.findIndex((s) => s.run?.endsWith('prepare-qualified-deployment.mjs resolve'));
const qualifiedCheckout = productionSteps.findIndex((s) => s.with?.path === 'qualified');
const productionAuth = productionSteps.findIndex((s) => s.uses?.startsWith('google-github-actions/auth@'));
const materializeQualified = productionSteps.findIndex((s) =>
  s.run?.endsWith('prepare-qualified-deployment.mjs materialize'),
);
const productionDeploy = productionSteps.findIndex((s) => s.run?.includes('execute-runtime-qualification.mjs deploy'));
const operatorBuild = productionSteps.findIndex(
  (s) => s.name === 'Build the qualified recording-operator dependencies',
);
assert.ok(qualifiedCheckout < operatorBuild && operatorBuild < productionAuth);
assert.equal(productionSteps[operatorBuild].if, undefined);
assert.equal(productionSteps[operatorBuild]['working-directory'], undefined);
assert.deepEqual(productionSteps[operatorBuild].run.trim().split('\n'), [
  'corepack yarn workspace @valerypopoff/rivet2-core run build',
  'corepack yarn workspace @valerypopoff/rivet2-node run build',
  'corepack yarn workspace @valerypopoff/rivet2-evaluations run build',
]);
assert.ok(
  productionSteps
    .slice(qualifiedCheckout + 1, operatorBuild)
    .some((s) => s.run === 'corepack yarn install --immutable'),
);
assert.ok(resolveQualified >= 0 && resolveQualified < qualifiedCheckout && qualifiedCheckout < productionAuth);
assert.ok(productionAuth < materializeQualified && materializeQualified < productionDeploy);
assert.equal(productionSteps[qualifiedCheckout].with.ref, '${{ steps.reuse.outputs.source_sha }}');
assert.equal(productionSteps[qualifiedCheckout].with['persist-credentials'], false);
assert.equal(productionSteps[resolveQualified]['working-directory'], '.');
assert.equal(productionSteps[materializeQualified]['working-directory'], '.');
assert.match(productionSteps[productionDeploy].run, /deploy-qualified-production\.mjs/);
assert.equal(
  automaticQualification.jobs.deploy.defaults.run['working-directory'],
  "${{ inputs.qualified_publication_run_id != '' && 'qualified' || '.' }}",
);
for (const job of [automaticQualification.jobs.built, automaticQualification.jobs.qualified]) {
  assert.equal(job.env.RIVET_QUALIFICATION_SIZING_REQUESTS, '${{ inputs.sizing_requests }}');
  assert.equal(job.env.RIVET_QUALIFICATION_DEPLOY_PRODUCTION, '${{ inputs.deploy_production }}');
}
assert.equal(automaticQualification.jobs.deploy['runs-on'], 'ubuntu-latest');
assert.equal(automaticQualification.jobs.deploy.permissions['id-token'], 'write');
assert.equal(automaticQualification.jobs.qualified.env.RIVET_QUALIFICATION_COORDINATOR_MODE, 'external');
assert.equal(automaticQualification.jobs.deploy.environment, 'rivet-production');
assert.equal(
  automaticQualification.jobs.deploy.env.QUALIFIED_MANIFEST_DIGEST,
  '${{ needs.publish.outputs.manifest_digest }}',
);
for (const job of Object.values(automaticQualification.jobs)) {
  for (const step of job.steps ?? []) {
    assert.ok(!step.uses || /@[a-f0-9]{40}$/.test(step.uses), 'Qualification actions must be immutable');
    assert.ok(!String(step.run ?? '').includes('${{ inputs.'), 'Dispatch inputs must not become shell source');
  }
}
assert.ok(
  automaticQualification.jobs.qualified.steps.some((step) =>
    step.run?.endsWith('execute-runtime-qualification.mjs execute'),
  ),
);
assert.ok(
  automaticQualification.jobs.deploy.steps.some((step) =>
    step.run?.includes('execute-runtime-qualification.mjs deploy'),
  ),
);
assert.equal(
  findStep(
    runtimeQualification.jobs.publish,
    'Retain the qualified manifest and sanitized declarations',
    'Runtime qualification',
  ).if,
  "${{ always() && steps.qualification.outcome == 'success' }}",
  'A validated packet must survive publication failure or cancellation for unknown-outcome recovery.',
);
const buildJobs = build.workflow.jobs;
assert.deepEqual(build.workflow.on.push.branches, ['develop', 'main'], 'Build pushes must skip VM-only staging.');
assert.deepEqual(
  build.workflow.on.pull_request.branches,
  ['develop', 'main'],
  'Staging PRs use Studio Server verification, not the repository-wide Build matrix.',
);
assertIncludesAll(
  Object.keys(buildJobs),
  [
    'compiled-artifacts',
    'package-tests',
    'supporting-tests',
    'frontend-build',
    'package-lint',
    'static-validation',
    'javascript-audit',
    'rust-audit',
    'build',
  ],
  'Build jobs',
);
assert.equal(build.workflow.concurrency['cancel-in-progress'], true, 'Build must cancel superseded refs.');
assert.equal(
  build.workflow.concurrency.group,
  'build-${{ github.event_name }}-${{ github.event.pull_request.number || github.ref }}',
  'Delayed pull-request events must not cancel main or develop pushes.',
);
assert.equal(buildJobs['package-tests'].strategy['fail-fast'], false);
assert.equal(buildJobs['package-lint'].strategy['fail-fast'], false);
assert.equal(buildJobs['package-lint'].needs, undefined, 'Source-only lint must not wait for compiled artifacts.');
assert.deepEqual(asArray(buildJobs['package-tests'].needs), ['compiled-artifacts']);
assert.equal(buildJobs['package-tests'].strategy['max-parallel'], 6);
assert.equal(buildJobs['package-lint'].strategy['max-parallel'], 2);
assert.deepEqual(
  buildJobs['package-lint'].strategy.matrix.include.flatMap((entry) => entry.command.split(/\s*&&\s*/)).sort(),
  [
    '@valerypopoff/rivet2-core',
    '@valerypopoff/rivet2-node',
    '@valerypopoff/rivet2-evaluations',
    '@valerypopoff/rivet-app',
    '@valerypopoff/rivet-app-executor',
    '@valerypopoff/rivet2-cli',
  ]
    .map((workspace) => `yarn workspace ${workspace} run lint`)
    .sort(),
  'Grouped lint retains all six workspaces exactly once.',
);
assert.deepEqual(
  [...buildJobs['package-tests'].strategy.matrix.include, ...buildJobs['supporting-tests'].strategy.matrix.include]
    .flatMap((entry) => entry.command.split(/\s*&&\s*yarn\s+/))
    .sort(),
  [
    'test:app --shard-index 0 --shard-count 4',
    'test:app --shard-index 1 --shard-count 4',
    'test:app --shard-index 2 --shard-count 4',
    'test:app --shard-index 3 --shard-count 4',
    'test:app-executor',
    'test:cli',
    'test:evaluations',
    'test:node',
    'workspace @valerypopoff/rivet2-core run test:shard',
    'workspace @valerypopoff/rivet2-core run test:shard',
  ],
  'Build test matrix must retain every package suite, two Core shards and all four App shards.',
);
assert.deepEqual(
  buildJobs['package-tests'].strategy.matrix.include
    .filter((entry) => entry['core-shard'])
    .map((entry) => entry['core-shard'])
    .sort(),
  ['1/2', '2/2'],
  'Both native Node test-runner Core partitions must run exactly once.',
);
const compiledArtifactUpload = findStep(
  buildJobs['compiled-artifacts'],
  'Upload compiled dependencies',
  'Compiled-artifacts job',
);
const packageTestStep = findStep(buildJobs['package-tests'], 'Test ${{ matrix.label }}', 'Package-tests job');
assert.equal(packageTestStep.env?.RIVET_CORE_TEST_SHARD, '${{ matrix.core-shard }}');
assert.equal(packageTestStep.env?.RIVET_APP_TEST_DEPENDENCIES, 'prebuilt');
assert.equal(
  findStep(buildJobs['supporting-tests'], 'Test ${{ matrix.label }}', 'Supporting-tests job').env
    ?.RIVET_NODE_TEST_DEPENDENCIES,
  'prebuilt',
);
const compiledArtifactDownload = findStep(
  buildJobs['package-tests'],
  'Download compiled dependencies',
  'Package-tests job',
);
const compiledArtifactVerification = findStep(
  buildJobs['compiled-artifacts'],
  'Verify compiled workspace exports',
  'Compiled-artifacts job',
);
const restoredArtifactVerification = findStep(
  buildJobs['package-tests'],
  'Verify restored compiled dependencies',
  'Package-tests job',
);
assert.equal(compiledArtifactVerification.run, 'yarn check:compiled-workspace-exports');
assert.equal(restoredArtifactVerification.run, 'yarn check:compiled-workspace-exports');
assert.ok(
  buildJobs['compiled-artifacts'].steps.indexOf(compiledArtifactVerification) <
    buildJobs['compiled-artifacts'].steps.indexOf(compiledArtifactUpload),
  'Compiled exports must be verified before upload.',
);
assert.ok(
  buildJobs['package-tests'].steps.indexOf(compiledArtifactDownload) <
    buildJobs['package-tests'].steps.indexOf(restoredArtifactVerification),
  'Restored exports must be verified after download.',
);
assert.ok(
  buildJobs['package-tests'].steps.indexOf(restoredArtifactVerification) <
    buildJobs['package-tests'].steps.findIndex((step) => step.name === 'Test ${{ matrix.label }}'),
  'Restored exports must be verified before package tests.',
);
assert.equal(compiledArtifactUpload.with?.name, 'build-dependencies-${{ github.sha }}');
assert.equal(
  compiledArtifactUpload.with?.overwrite,
  true,
  'The sole compiled-artifact producer must replace an artifact when its job is re-run.',
);
assert.equal(compiledArtifactDownload.with?.name, compiledArtifactUpload.with?.name);
assert.equal(
  compiledArtifactDownload.with?.path,
  'packages',
  'Package tests must restore compiled exports beneath their package-defined paths.',
);
assert.equal(
  build.source.includes('run: yarn check:graph-builder-assets'),
  false,
  'Build must not duplicate the graph asset check already owned by test:style.',
);
assert.equal(buildJobs['javascript-audit']['timeout-minutes'], 20, 'JavaScript audit must have a bounded job timeout.');
const rustPolicyStep = findStep(buildJobs['rust-audit'], 'Verify current Rust audit exception policy', 'Rust audit');
assert.equal(rustPolicyStep.shell, 'bash');
assert.match(rustPolicyStep.run, /cargo audit --json --file packages\/app\/src-tauri\/Cargo\.lock\b/);
assert.doesNotMatch(rustPolicyStep.run, /\|\|\s*(?:true\b|:)/, 'Rust audit must preserve unexpected process failures.');
assert.match(rustPolicyStep.run, /node scripts\/checks\/check-rust-audit-exceptions\.mjs --audit-report/);
const configuredRustAudit = findStep(buildJobs['rust-audit'], 'Audit Rust dependencies', 'Rust audit');
assert.equal(configuredRustAudit['working-directory'], 'packages/app/src-tauri');
assert.equal(configuredRustAudit.run, 'cargo audit --no-fetch');
assert.equal(
  findStep(buildJobs['javascript-audit'], 'Audit JavaScript dependencies', 'JavaScript-audit job').run,
  'yarn security:audit',
);
assert.equal(
  buildJobs['static-validation'].steps.some((step) => step.name === 'Audit JavaScript dependencies'),
  false,
  'Static validation must not hide the network-dependent JavaScript audit.',
);
const imageContracts = findStep(
  buildJobs['static-validation'],
  'Verify image and launcher contracts',
  'Static validation',
);
assert.equal(
  imageContracts.run,
  'yarn workspace @valerypopoff/rivet-studio-server-api run test:files src/tests/proxy-image-contract.test.ts',
);
assert.ok(
  buildJobs['static-validation'].steps.indexOf(imageContracts) <
    buildJobs['static-validation'].steps.indexOf(
      findStep(buildJobs['static-validation'], 'Test style', 'Static validation'),
    ),
  'Source-only image contracts must fail on PRs before the longer style and image build checks.',
);
assertIncludesAll(
  asArray(buildJobs.build.needs),
  [
    'compiled-artifacts',
    'package-tests',
    'supporting-tests',
    'frontend-build',
    'package-lint',
    'static-validation',
    'javascript-audit',
    'rust-audit',
  ],
  'Build aggregator',
);
const buildGate = findStep(buildJobs.build, 'Require every Build gate', 'Build aggregator');
assert.equal(
  findStep(buildJobs['compiled-artifacts'], 'Build', 'Runtime compiler').run,
  'yarn studio-server:build:dependencies',
);
assert.equal(buildJobs['package-tests'].strategy.matrix.include.length, 6);
assert.equal(buildJobs['supporting-tests'].strategy['max-parallel'], 2);
assert.equal(buildJobs['supporting-tests'].strategy['fail-fast'], false);
for (const id of ['supporting-tests', 'frontend-build']) {
  const job = buildJobs[id];
  assert.deepEqual(asArray(job.needs), ['compiled-artifacts']);
  const download = findStep(job, 'Download compiled dependencies', id);
  const verify = findStep(job, 'Verify restored compiled dependencies', id);
  assert.equal(download.with.name, compiledArtifactUpload.with.name);
  assert.equal(download.with.path, 'packages');
  assert.equal(verify.run, 'yarn check:compiled-workspace-exports');
  assert.ok(job.steps.indexOf(download) < job.steps.indexOf(verify));
  const consume = findStep(
    job,
    id === 'frontend-build' ? 'Build desktop frontend and CLI' : 'Test ${{ matrix.label }}',
    id,
  );
  assert.ok(job.steps.indexOf(verify) < job.steps.indexOf(consume), `${id} must verify exports before use.`);
}
assert.equal(
  findStep(buildJobs['frontend-build'], 'Build desktop frontend and CLI', 'Frontend compiler').run,
  'yarn workspace @valerypopoff/rivet-app run build && yarn workspace @valerypopoff/rivet2-cli run build',
);
assert.equal(buildGate.env?.FRONTEND_RESULT, '${{ needs.frontend-build.result }}');
assert.equal(buildGate.env?.SUPPORTING_TEST_RESULT, '${{ needs.supporting-tests.result }}');
assert.match(buildGate.run, /\$FRONTEND_RESULT/);
assert.match(buildGate.run, /\$SUPPORTING_TEST_RESULT/);
assert.equal(buildGate.env?.JAVASCRIPT_AUDIT_RESULT, '${{ needs.javascript-audit.result }}');
assert.match(buildGate.run, /\$JAVASCRIPT_AUDIT_RESULT/, 'Build aggregator must require the JavaScript audit result.');
assert.match(build.source, /job-timing\.mjs finish-at/, 'Build must report the complete workflow critical path.');
const buildTimingCheckout = findActionStep(buildJobs.build, 'actions/checkout@v6', 'Build timing');
assert.equal(buildTimingCheckout.with?.['sparse-checkout'], 'scripts/ci/job-timing.mjs');
assert.equal(buildTimingCheckout.with?.['sparse-checkout-cone-mode'], false);

const studio = parseWorkflow('.github/workflows/studio-server-verify.yml');
assert.deepEqual(
  studio.workflow.on.push.branches,
  ['develop'],
  'Staging pushes use reusable Studio Server verification inside Build Images, not a duplicate standalone run.',
);
assertIncludesAll(studio.workflow.on.pull_request.branches, ['develop', 'staging'], 'Studio Server PR branches');
const verificationBody = parseWorkflow('.github/workflows/studio-server-verification-jobs.yml');
const studioJobs = verificationBody.workflow.jobs;
assert.equal(
  findStep(studio.workflow.jobs.changes, 'Check Out Repository', 'Studio classification').with?.['fetch-depth'],
  1,
);
assert.equal(
  findStep(studio.workflow.jobs.changes, 'Check Out Repository', 'Studio classification').with?.['sparse-checkout'],
  'scripts/ci/ci-change-policy.mjs',
);
assert.equal(
  findStep(studio.workflow.jobs.changes, 'Check Out Repository', 'Studio classification').with?.[
    'sparse-checkout-cone-mode'
  ],
  false,
);
assert.ok(studio.workflow.on.workflow_call, 'Standalone verification must retain its guarded callable entry point.');
assert.equal(
  studio.workflow.concurrency.group,
  'verify-studio-server-${{ github.event_name }}-${{ github.event.pull_request.number || github.ref }}',
  'Studio pull-request, branch and manual verification must retain separate cancellation ownership.',
);
assert.equal(
  studio.workflow.permissions.actions,
  'read',
  'Studio verification needs Actions read access for timing summaries.',
);
assert.match(
  String(studio.workflow.concurrency['cancel-in-progress']),
  /event_name.*push.*ref_type.*branch.*event_name.*pull_request/,
  'Studio verification must cancel stale branch and pull-request runs without canceling manual or tagged releases.',
);
assertIncludesAll(
  Object.keys(studioJobs),
  [
    'build-studio-server',
    'api-tests',
    'web-tests',
    'editor-regression',
    'host-compatibility',
    'repository-contracts',
    'deployment-contracts',
    'verify',
  ],
  'Studio Server verification jobs',
);
assert.deepEqual(
  studioJobs['api-tests'].strategy.matrix.include.map((entry) => entry.shard),
  [0, 1, 2, 3],
);
assert.equal(studioJobs['api-tests'].strategy['fail-fast'], false);
assert.equal(studioJobs['api-tests'].strategy['max-parallel'], 4);
assert.equal(
  findStep(studioJobs['api-tests'], 'Run API test shard', 'API tests').env?.RIVET_API_TEST_RUNTIME,
  'prebuilt',
);
assert.equal(
  findStep(studioJobs['editor-regression'], 'Run hosted editor regressions', 'Editor regressions').env
    ?.RIVET_API_TEST_RUNTIME,
  'prebuilt',
);
assert.equal(
  findStep(
    studioJobs['deployment-contracts'],
    'Verify async endpoint completion with managed storage',
    'Managed contracts',
  ).env?.RIVET_API_TEST_RUNTIME,
  'prebuilt',
);
assert.deepEqual(asArray(studioJobs['build-studio-server'].needs), []);
assert.deepEqual(asArray(studioJobs['api-tests'].needs), ['build-studio-server']);
assert.deepEqual(asArray(studioJobs['web-tests'].needs), ['build-studio-server']);
assert.deepEqual(asArray(studioJobs['editor-regression'].needs), ['build-studio-server']);
assert.deepEqual(studioJobs['editor-regression'].strategy.matrix.include, [
  { shard: '1/7', label: 1 },
  { shard: '2/7', label: 2 },
  { shard: '3/7', label: 3 },
  { shard: '4/7', label: 4 },
  { shard: '5/7', label: 5 },
  { shard: '6/7', label: 6 },
  { shard: '7/7', label: 7 },
]);
assert.equal(studioJobs['editor-regression'].strategy['fail-fast'], false);
assert.equal(studioJobs['editor-regression'].strategy['max-parallel'], 7);
const editorJob = studioJobs['editor-regression'];
assert.equal(editorJob.container, undefined, 'Real Docker-backed test fixtures must retain their host loopback.');
assert.match(
  editorJob.env.RIVET_CI_BROWSER_IMAGE,
  /^mcr\.microsoft\.com\/playwright:v\d+\.\d+\.\d+-noble@sha256:[a-f0-9]{64}$/,
);
assert.ok(editorJob.env.RIVET_CI_BROWSER_IMAGE.includes(`:v${editorJob.env.RIVET_CI_PLAYWRIGHT_VERSION}-noble@`));
assert.equal(editorJob.env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD, '1');
assert.equal(editorJob.env.PW_TEST_CONNECT_WS_ENDPOINT, browserCiEndpoint);
assert.equal(editorJob.env.PW_TEST_CONNECT_EXPOSE_NETWORK, '<loopback>');
assert.equal(editorJob['timeout-minutes'], 20);
assert.equal(findStep(editorJob, 'Install dependencies', 'Editor shards')['timeout-minutes'], 3);
const browserCheck = findStep(editorJob, 'Prepare browser runtime', 'Editor shards');
const browserTests = findStep(editorJob, 'Run hosted editor regressions', 'Editor shards');
assert.match(browserCheck.run, /yarn node scripts\/ci\/verify-browser-environment\.mjs/);
function checkBrowserImageSetup(setup) {
  assert.match(
    setup.run,
    /^node scripts\/ci\/pull-docker-image\.mjs "\$RIVET_CI_BROWSER_IMAGE"\ncontainer_id=\$\(docker create --pull=never --init --ipc=host --publish 127\.0\.0\.1:3100:3100 /,
  );
}
checkBrowserImageSetup(browserCheck);
assert.match(browserCheck.run, /target=\/workspace,readonly/);
assert.match(browserCheck.run, /--host 0\.0\.0\.0 --port 3100/);
assert.ok(browserCheck.run.indexOf('echo "container_id=') < browserCheck.run.indexOf('docker start'));
assert.equal(browserCheck['timeout-minutes'], 4);
assert.equal(browserTests['timeout-minutes'], 12);
assert.ok(editorJob.steps.indexOf(browserCheck) < editorJob.steps.indexOf(browserTests));
assert.match(findStep(editorJob, 'Report browser setup timing', 'Editor shards').run, /job-timing\.mjs finish/);
assert.equal(
  findStep(editorJob, 'Report browser setup timing', 'Editor shards').if,
  "${{ !cancelled() && env.RIVET_CI_JOB_STARTED_AT != '' }}",
  'Failed setup still reports elapsed time without admitting the test step.',
);
assert.equal(findStep(editorJob, 'Upload Playwright failure artifacts', 'Editor shards').if, '${{ !cancelled() }}');
assert.doesNotMatch(editorJob.steps.map((step) => step.run ?? '').join('\n'), /playwright install|apt-get|\bnpx\b/);
const browserCleanup = findStep(editorJob, 'Stop owned browser runtime', 'Editor shards');
assert.equal(browserCleanup.if, "${{ always() && steps.browser-runtime.outputs.container_id != '' }}");
assert.match(browserCleanup.run, /docker inspect --format.*rivet\.ci\.browser/);
assert.match(browserCleanup.run, /docker rm -f "\$CONTAINER_ID"/);
assert.equal(
  findStep(studioJobs['editor-regression'], 'Run hosted editor regressions', 'Editor shards').env
    .RIVET_EDITOR_TEST_SHARD,
  '${{ matrix.shard }}',
);
assert.match(
  findStep(studioJobs['editor-regression'], 'Upload Playwright failure artifacts', 'Editor shards').with.name,
  /matrix\.label/,
);
const executorRetirement = findStep(studioJobs['web-tests'], 'Verify accepted executor retirement', 'Web tests');
const serverScripts = JSON.parse(read('package.json')).scripts;
assert.equal(
  serverScripts['studio-server:verify:executor-retirement'],
  'tsx --test packages/app-executor/bin/executor.retirement.test.mts',
);
assert.doesNotMatch(
  serverScripts['studio-server:verify:production-cutover'],
  /executor\.retirement|verify:executor-retirement/,
  'Source-only repository contracts must not import compiled runtime packages.',
);
assert.match(
  serverScripts['studio-server:test'],
  /studio-server:build && yarn studio-server:verify:executor-retirement/,
);
assert.equal(executorRetirement.run, 'yarn studio-server:verify:executor-retirement');
assert.equal(executorRetirement.if, undefined, 'Retirement coverage is mandatory in the single web-tests job.');
assert.equal(executorRetirement['continue-on-error'], undefined);
assert.equal(
  Object.values(studioJobs)
    .flatMap((job) => job.steps ?? [])
    .filter((step) => step.run === executorRetirement.run).length,
  1,
  'Retirement coverage must run exactly once.',
);
const subgraphLoader = findStep(studioJobs['web-tests'], 'Verify hosted executor Subgraph loader', 'Web tests');
assert.equal(subgraphLoader.run, 'yarn workspace @valerypopoff/rivet-studio-server-executor run test:runtime');
assert.ok(
  studioJobs['web-tests'].steps.indexOf(subgraphLoader) >
    studioJobs['web-tests'].steps.indexOf(
      findStep(studioJobs['web-tests'], 'Verify restored compiled workspace dependencies', 'Web tests'),
    ),
  'Hosted loader regressions require verified compiled Core/Node builds.',
);
assert.match(serverScripts['studio-server:verify:production-cutover'], /rivet-studio-server-executor run test:source$/);
assert.doesNotMatch(serverScripts['studio-server:verify:production-cutover'], /test:runtime/);
assert.match(serverScripts['studio-server:test'], /rivet-studio-server-executor run test:runtime/);
assert.ok(
  studioJobs['web-tests'].steps.indexOf(executorRetirement) >
    studioJobs['web-tests'].steps.indexOf(
      findStep(studioJobs['web-tests'], 'Verify restored compiled workspace dependencies', 'Web tests'),
    ),
  'Real executor retirement requires verified same-commit Core/Node builds, not source-only contracts.',
);
assert.deepEqual(asArray(studioJobs['host-compatibility'].needs), []);
assert.deepEqual(asArray(studioJobs['repository-contracts'].needs), []);
const repositoryContracts = studioJobs['repository-contracts'];
const repositoryCheckout = findStep(repositoryContracts, 'Check Out Repository', 'Repository contracts');
assert.equal(repositoryCheckout.with['fetch-depth'], 1);
assert.equal(repositoryCheckout.with['fetch-tags'], false);
assert.equal(repositoryCheckout['timeout-minutes'], 5);
assert.equal(repositoryContracts['timeout-minutes'], 15);
assert.equal(repositoryCheckout.with.filter, 'blob:none');
assert.equal(repositoryCheckout.with['sparse-checkout-cone-mode'], false);
assert.deepEqual(repositoryCheckout.with['sparse-checkout'].trim().split(/\r?\n/), [
  '/*',
  '!/packages/app/sidecars/pnpm/pnpm-aarch64-apple-darwin',
  '!/packages/app/sidecars/pnpm/pnpm-aarch64-unknown-linux-gnu',
  '!/packages/app/sidecars/pnpm/pnpm-x86_64-apple-darwin',
  '!/packages/app/sidecars/pnpm/pnpm-x86_64-pc-windows-msvc.exe',
  '!/packages/app/sidecars/pnpm/pnpm-x86_64-unknown-linux-gnu',
]);
assert.deepEqual(repositoryCheckout.env, {
  GIT_HTTP_LOW_SPEED_LIMIT: '1024',
  GIT_HTTP_LOW_SPEED_TIME: '30',
});
const migrationHistory = findStep(repositoryContracts, 'Prepare migration Git evidence', 'Repository contracts');
assert.equal(migrationHistory.run, 'node scripts/ci/prepare-migration-history.mjs');
assert.equal(migrationHistory['timeout-minutes'], 4);
assert.ok(
  repositoryContracts.steps.indexOf(migrationHistory) <
    repositoryContracts.steps.indexOf(findStep(repositoryContracts, 'Verify migration ledger', 'Repository contracts')),
);
assert.equal(
  findStep(repositoryContracts, 'Report timing', 'Repository contracts').if,
  "${{ !cancelled() && env.RIVET_CI_JOB_STARTED_AT != '' }}",
);
const deploymentContracts = studioJobs['deployment-contracts'];
const deploymentTests = findStep(
  deploymentContracts,
  'Verify Kubernetes and deployment contracts',
  'Deployment contracts',
);
assert.equal(deploymentTests.run, 'yarn studio-server:verify:kubernetes --ci-deployment-lane');
assert.equal(deploymentTests.if, "matrix.lane == 'deployment'");
assert.equal(deploymentTests['continue-on-error'], undefined);
assertParallelMigrationVerification(verificationBody.workflow);
for (const [lane, names] of [
  [
    'managed',
    [
      'Verify compiled migrations on PostgreSQL',
      'Verify async endpoint completion with managed storage',
      'Verify recording crash recovery and immutable handoffs',
    ],
  ],
  ['deployment', ['Set Up Kubernetes Tools', 'Verify Kubernetes and deployment contracts']],
  [
    'gateway',
    [
      'Verify proxy DNS outages, browser continuity and address recovery',
      'Verify single-VM nginx TLS gateway',
      'Verify trusted-client proxy templates and executor upgrades',
    ],
  ],
]) {
  for (const name of names) {
    assert.equal(findStep(deploymentContracts, name, 'Deployment contracts').if, `matrix.lane == '${lane}'`);
  }
}
assert.equal(
  findStep(studioJobs['deployment-contracts'], 'Verify compiled migrations on PostgreSQL', 'Deployment contracts').run,
  'yarn node deploy/studio-server/scripts/verify-managed-workflow-schema.mjs',
);
const compiledStudioArtifactUpload = findStep(
  studioJobs['build-studio-server'],
  'Upload compiled Studio Server dependencies',
  'Build Studio Server job',
);
const compiledStudioArtifactVerification = findStep(
  studioJobs['build-studio-server'],
  'Verify compiled workspace dependencies',
  'Build Studio Server job',
);
assert.equal(compiledStudioArtifactVerification.run, 'yarn check:compiled-workspace-exports');
assert.ok(
  studioJobs['build-studio-server'].steps.indexOf(compiledStudioArtifactVerification) <
    studioJobs['build-studio-server'].steps.indexOf(compiledStudioArtifactUpload),
  'Studio Server workspace dependencies must be verified before upload.',
);
assert.equal(compiledStudioArtifactUpload.with?.name, 'studio-server-build-${{ github.sha }}');
assert.equal(
  compiledStudioArtifactUpload.with?.overwrite,
  true,
  'The sole Studio Server artifact producer must replace an artifact when its job is re-run.',
);
for (const jobName of ['api-tests', 'web-tests', 'editor-regression', 'deployment-contracts']) {
  const compiledStudioArtifactDownload = findStep(
    studioJobs[jobName],
    'Download compiled Studio Server dependencies',
    `${jobName} job`,
  );
  assert.equal(compiledStudioArtifactDownload.with?.name, compiledStudioArtifactUpload.with?.name);
  assert.equal(
    compiledStudioArtifactDownload.with?.path,
    'packages',
    `${jobName} must restore compiled workspace exports beneath packages/.`,
  );
  const restoredStudioArtifactVerification = findStep(
    studioJobs[jobName],
    'Verify restored compiled workspace dependencies',
    `${jobName} job`,
  );
  assert.equal(
    restoredStudioArtifactVerification.run.trim(),
    'node deploy/studio-server/scripts/build-execution-owner.mjs --restore\nyarn check:compiled-workspace-exports',
  );
  assert.ok(
    studioJobs[jobName].steps.indexOf(compiledStudioArtifactDownload) <
      studioJobs[jobName].steps.indexOf(restoredStudioArtifactVerification),
    `${jobName} must verify restored workspace dependencies after download.`,
  );
}

const images = parseWorkflow('.github/workflows/studio-server-images.yml');
assertRecoveryProofJoin({
  images: images.workflow,
  publisher: qualificationPublisher,
  recovery: parseWorkflow('.github/workflows/studio-server-actor-recovery.yml').workflow,
  finalizer: parseWorkflow('.github/workflows/studio-server-finalize-tooling.yml').workflow,
  reusable: parseWorkflow('.github/workflows/studio-server-ha-scenario.yml').workflow,
});
const haWorkflow = parseWorkflow('.github/workflows/studio-server-ha-scenario.yml');
const haScenario = haWorkflow.workflow.jobs.scenario;
assertEarlyHaPolicy(images.workflow, haWorkflow.workflow);
const imageJobs = images.workflow.jobs;
for (const file of [
  'deploy/studio-server/scripts/prod-docker.mjs',
  'deploy/studio-server/images/qualification/Dockerfile',
  'packages/studio-server-api/src/tests/workflow-storage-migration-managed.integration.ts',
])
  assert.equal(
    selectsPushPath(images.workflow, file),
    false,
    `Tooling alone must not build application images: ${file}`,
  );
for (const runtime of [
  'execution-autoscaler-entry.mjs',
  'release-operation-journal.mjs',
  'release-operation-state.mjs',
  'read-concurrently.mjs',
])
  assert.ok(
    selectsPushPath(images.workflow, 'deploy/studio-server/scripts/lib/' + runtime),
    `Missing runtime input: ${runtime}`,
  );
assert.equal(
  imageJobs['release-manifest'].env.INSTALLED_PREDECESSOR_DIGEST,
  "${{ github.ref == 'refs/heads/main' && (inputs.installed_predecessor_digest || vars.RIVET_INSTALLED_PREDECESSOR_DIGEST) || '' }}",
  'Only main may use an installed-predecessor pin; explicit dispatch input takes precedence over the temporary build pin.',
);
assertIncludesAll(images.workflow.on.push.branches, ['staging', 'main'], 'Image push branches');
const capacityDispatchInput = images.workflow.on.workflow_dispatch?.inputs?.run_managed_kubernetes_capacity_gate;
assert.equal(
  capacityDispatchInput?.type,
  'boolean',
  'Image workflow must expose a boolean manual capacity-certificate input.',
);
assert.equal(capacityDispatchInput?.default, false, 'The capacity certificate must never run implicitly.');
const capacityObserveDispatchInput =
  images.workflow.on.workflow_dispatch?.inputs?.run_managed_kubernetes_capacity_observe;
assert.equal(
  capacityObserveDispatchInput?.type,
  'boolean',
  'Image workflow must expose a boolean manual capacity-observation input.',
);
assert.equal(capacityObserveDispatchInput?.default, false, 'Capacity observation must never run implicitly.');
const jointCapacityDispatchInput =
  images.workflow.on.workflow_dispatch?.inputs?.run_managed_kubernetes_evaluation_joint_capacity_gate;
assert.equal(
  jointCapacityDispatchInput?.type,
  'boolean',
  'Image workflow must expose a boolean manual joint Evaluation/capacity input.',
);
assert.equal(
  jointCapacityDispatchInput?.default,
  false,
  'The joint Evaluation/capacity certificate must never run implicitly.',
);
const lineageBootstrapInput = images.workflow.on.workflow_dispatch?.inputs?.allow_release_lineage_bootstrap;
assert.equal(
  lineageBootstrapInput?.default,
  false,
  'Starting a new production release lineage must require an explicit manual acknowledgement.',
);
assert.equal(
  images.workflow.permissions.actions,
  'read',
  'Image builds must pass Actions read access into reusable verification.',
);
assert.match(
  String(images.workflow.concurrency['cancel-in-progress']),
  /event_name.*push.*ref_type.*branch/,
  'Image runs may be canceled only for stale branch pushes.',
);
assert.match(
  images.source,
  /SOURCE_TAG: candidate-\$\{\{ github\.sha \}\}-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/,
  'Candidate image tags must be isolated per workflow attempt so a re-run cannot overwrite another candidate.',
);
assertIncludesAll(
  Object.keys(imageJobs),
  [
    'source-contracts',
    'verify-repository',
    'build-and-push',
    'release-manifest',
    'scan-images',
    'fast-container-smoke',
    'managed-kubernetes-release-gate',
    'managed-kubernetes-ha-evidence',
    'promote-images',
  ],
  'Image jobs',
);
const promotionCondition = String(imageJobs['promote-images'].if);
assert.deepEqual(asArray(imageJobs['fast-container-smoke'].needs), ['build-and-push', 'release-manifest']);
assert.equal(
  imageJobs['fast-container-smoke'].env.STUDIO_SERVER_CANDIDATE_MANIFEST,
  'artifacts/studio-server-release-manifest/candidate-release-manifest.json',
);
// Candidate smoke uses HTTP/WebSockets; its old browser consumer was the retired SQLite rehearsal.
assert.equal(imageJobs['fast-container-smoke'].container, undefined, 'Candidate smoke needs host Docker access.');
assert.equal(
  imageJobs['fast-container-smoke'].steps.some((step) => step.id === 'browser-runtime'),
  false,
  'Do not provision an unused browser runtime for the HTTP/WebSocket image smoke.',
);
for (const [id, before] of [['managed-kubernetes-release-gate', 'Create Disposable Kind Cluster']]) {
  const job = id === 'managed-kubernetes-release-gate' ? haScenario : imageJobs[id];
  for (const key of [
    'RIVET_CI_BROWSER_IMAGE',
    'RIVET_CI_PLAYWRIGHT_VERSION',
    'PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD',
    'PW_TEST_CONNECT_WS_ENDPOINT',
    'PW_TEST_CONNECT_EXPOSE_NETWORK',
  ])
    assert.equal(job.env[key], editorJob.env[key], `${id} must use the verified editor browser runtime.`);
  assert.equal(job.container, undefined, `${id} needs host Docker and loopback access.`);
  const setup = findStep(job, 'Prepare browser runtime', id);
  assert.equal(setup.id, 'browser-runtime');
  assert.equal(setup['timeout-minutes'], 4);
  assert.ok(job.steps.indexOf(setup) < job.steps.indexOf(findStep(job, before, id)));
  assert.equal(
    setup.run.trim(),
    'node scripts/ci/pull-docker-image.mjs "$RIVET_CI_BROWSER_IMAGE"\nyarn node scripts/ci/verify-browser-environment.mjs start',
  );
  assert.equal(setup.env.EXPECTED_OWNER, '${{ github.run_id }}-${{ github.run_attempt }}-ha-${{ inputs.scenario }}');
  assert.doesNotMatch(job.steps.map((step) => step.run ?? '').join('\n'), /playwright install|apt-get|\bnpx\b/);
  const cleanup = findStep(job, 'Stop owned browser runtime', id);
  assert.equal(cleanup.if, "${{ always() && steps.browser-runtime.outputs.container_id != '' }}");
  assert.equal(cleanup.run, 'yarn node scripts/ci/verify-browser-environment.mjs stop');
  assert.equal(cleanup.env.EXPECTED_OWNER, setup.env.EXPECTED_OWNER);
  assert.equal(cleanup.env.CONTAINER_ID, '${{ steps.browser-runtime.outputs.container_id }}');
}
const proxyReuse = findStep(imageJobs['build-and-push'], 'Resolve unchanged proxy image', 'Component reuse');
assert.equal(
  findStep(imageJobs['build-and-push'], 'Check Out Repository', 'Component reuse').with.filter,
  "${{ matrix.service == 'proxy' && 'blob:none' || '' }}",
  'Proxy ancestry proof must not download historical image/desktop blobs',
);
assert.equal(proxyReuse.if, "${{ matrix.service == 'proxy' }}");
assert.match(proxyReuse.run, /prepare-component-image\.mjs/);
assert.equal(
  findStep(imageJobs['build-and-push'], 'Build and Push ${{ matrix.service }}', 'Component reuse').if,
  "${{ steps.reuse.outputs.reused != 'true' }}",
);
const scanImages = imageJobs['scan-images'];
assert.deepEqual(asArray(scanImages.needs), ['release-manifest']);
assert.deepEqual(scanImages.strategy.matrix.service, ['proxy', 'web', 'api', 'executor']);
for (const target of imageJobs['build-and-push'].strategy.matrix.include) {
  assert.deepEqual(
    target.platforms.split(','),
    imagePlatforms[target.service],
    'Every published architecture must be scanned',
  );
}
assert.equal(scanImages.strategy['fail-fast'], false);
assert.deepEqual(scanImages.permissions, { actions: 'read', contents: 'read', packages: 'read' });
const scanProducer = imageJobs['build-and-push'];
const scanNode = findStep(scanProducer, 'Set up Node for image proof and scans', 'Container security');
assert.equal(scanNode.if, undefined);
assert.equal(scanNode.with['node-version'], 24);
for (const input of ['scripts/ci/scan-container-images.mjs', 'scripts/ci/verify-container-scan.mjs'])
  assert.ok(images.workflow.on.push.paths.includes(input), `${input}: changes must trigger image verification`);
const earlyScan = findStep(scanProducer, 'Scan every published architecture immediately', 'Container security');
assert.match(earlyScan.run, /--image "\$\{SCAN_REPOSITORY\}@\$\{digest\}" --service "\$SCAN_SERVICE"/);
assert.match(earlyScan.run, /--source-sha "\$GITHUB_SHA"/);
assert.equal(earlyScan.env.SCAN_REPOSITORY, '${{ matrix.image }}');
assert.equal(earlyScan.env.SCAN_SERVICE, '${{ matrix.service }}');
const scanStep = findStep(scanImages, 'Verify every scanned digest and architecture', 'Container security');
assert.match(scanStep.run, /verify-container-scan\.mjs/);
assert.match(scanStep.run, /--manifest artifacts\/studio-server-release-manifest\/candidate-release-manifest\.json/);
assert.match(scanStep.run, /--service \$\{\{ matrix\.service \}\}/);
assert.equal(scanStep['continue-on-error'], undefined, 'Container security must fail closed');
const scanEvidence = findStep(scanProducer, 'Retain container vulnerability evidence', 'Container security');
assert.equal(scanEvidence.if, '${{ always() }}');
assert.equal(scanEvidence.with['if-no-files-found'], 'error');
for (const file of [
  'deploy/studio-server/images/proxy/Dockerfile',
  'deploy/studio-server/compose/docker-compose.dev.yml',
  'deploy/studio-server/scripts/verify-proxy-dns.mjs',
  'deploy/studio-server/scripts/verify-trusted-client-proxy.mjs',
  'deploy/studio-server/scripts/lib/connection-reset-resources.mjs',
]) {
  const refs = read(file).match(/nginx:[\w.-]+(?:@sha256:[a-f0-9]{64})?/g) ?? [];
  assert.ok(refs.length && refs.every((reference) => reference === nginxImage), `${file}: NGINX reference drift`);
}
assert.match(read('deploy/studio-server/images/proxy/Dockerfile'), /brotli-libs>=1\.2\.1-r0/);
for (const service of ['api', 'executor', 'web', 'proxy', 'janitor', 'qualification']) {
  const dockerfile = read(`deploy/studio-server/images/${service}/Dockerfile`);
  const runtime =
    service === 'qualification'
      ? dockerfile.slice(dockerfile.indexOf('AS qualification-toolchain'))
      : dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
  for (const dependency of ['libcrypto3', 'libssl3']) {
    assert.ok(
      runtime.includes(`'${dependency}>=3.5.9-r2'`),
      `${service}: patched OpenSSL must be installed in the runtime stage`,
    );
  }
  for (const dependency of ['busybox', 'busybox-binsh', 'ssl_client']) {
    assert.ok(
      runtime.includes(`'${dependency}>=1.37.0-r32'`),
      `${service}: patched BusyBox packages must replace the pinned base versions`,
    );
  }
}
const apiDependencies = createRequire(path.join(rootDir, 'packages/studio-server-api/package.json'));
const expectedJanitorWs = apiDependencies('ws/package.json').version;
const expectedPnpmSpawn = '7.1.2';
assert.ok(
  read('deploy/studio-server/images/api/Dockerfile').includes(
    `--save-exact tar@8.0.4 undici@6.29.1 cross-spawn@${expectedPnpmSpawn}`,
  ),
  'Global pnpm must receive the audited cross-spawn version',
);
assert.ok(
  read('deploy/studio-server/images/api/Dockerfile').includes(
    'mv /tmp/rivet-npm-security/node_modules/cross-spawn /usr/local/lib/node_modules/pnpm/dist/node_modules/cross-spawn',
  ),
  'The separate pnpm dependency copy must be updated',
);
assert.ok(
  read('deploy/studio-server/images/janitor/Dockerfile').includes(`--save-exact ws@${expectedJanitorWs}`),
  'Janitor inline ws installation must match the audited workspace resolution',
);

for (const service of ['proxy', 'api']) {
  const dockerfile = read(`deploy/studio-server/images/${service}/Dockerfile`);
  const runtime = service === 'api' ? dockerfile.slice(dockerfile.lastIndexOf('\nFROM ')) : dockerfile;
  assert.ok(
    runtime.includes("'libexpat>=2.10.0-r0'"),
    `${service}: require the patched libexpat floor in the runtime package layer, not only a builder.`,
  );
}
for (const [packageName, minimum] of [
  ['curl', '8.23.0-r0'],
  ['libcurl', '8.23.0-r0'],
  ['libxslt', '1.1.43-r4'],
  ['libxml2', '2.13.9-r5'],
]) {
  assert.ok(
    read('deploy/studio-server/images/proxy/Dockerfile').includes(`'${packageName}>=${minimum}'`),
    `Proxy must retain the ${packageName} security floor; an unversioned cached APK layer can remain vulnerable.`,
  );
}
assert.equal(
  parseDocument(read('deploy/studio-server/compose/docker-compose.yml')).toJS().services.web.build.dockerfile,
  'deploy/studio-server/images/web/Dockerfile',
  'Compose source builds must not bypass the hardened production web image.',
);
const bundledYarnPath = parseDocument(read('.yarnrc.yml')).toJS().yarnPath;
assert.equal(
  bundledYarnPath,
  `.yarn/releases/yarn-${JSON.parse(read('package.json')).packageManager.split('@')[1].split('+')[0]}.cjs`,
);
for (const service of ['api', 'executor', 'web']) {
  const dockerfile = read(`deploy/studio-server/images/${service}/Dockerfile`);
  if (service === 'web') {
    const shared = dockerfile
      .split('FROM dependencies AS hosted-dependencies')[1]
      ?.split('FROM hosted-dependencies AS source')[0];
    assert.ok(shared, 'Web shared compilation must be separate from complete application sources');
    for (const pkg of ['core', 'evaluations']) assert.ok(shared.includes(`COPY packages/${pkg} ./packages/${pkg}`));
    assert.doesNotMatch(shared, /COPY packages \.\/packages/);
    assert.match(dockerfile, /FROM source AS development/);
    assert.match(dockerfile, /FROM source AS builder/);
  }
  const firstYarnCommand = dockerfile.search(/\byarn (?:config|install)\b/);
  assert.ok(firstYarnCommand >= 0, `${service}: missing dependency installation`);
  for (const setup of [
    `cp ${bundledYarnPath} /usr/local/lib/rivet-yarn.cjs`,
    'chmod 0755 /usr/local/lib/rivet-yarn.cjs',
    'ln -sf /usr/local/lib/rivet-yarn.cjs /usr/local/bin/yarn',
    'ln -sf /usr/local/lib/rivet-yarn.cjs /usr/local/bin/yarnpkg',
  ]) {
    assert.ok(
      dockerfile.slice(0, firstYarnCommand).includes(`${setup} && \\`),
      `${service}: require "${setup}" before installation so Corepack cannot download Yarn`,
    );
  }
  const references = [
    ...dockerfile.matchAll(/^(?:FROM |ARG NODE_IMAGE=)(node:[\w.-]+(?:@sha256:[a-f0-9]{64})?)/gm),
  ].map((match) => match[1]);
  assert.ok(
    references.length && references.every((reference) => reference === runtimeNodeImage),
    `${service}: Node base drift`,
  );
  if (service !== 'web') {
    assert.ok(dockerfile.includes(`FROM --platform=$BUILDPLATFORM ${esbuildCompilerImage} AS esbuild-security`));
    assert.match(dockerfile, /ARG TARGETARCH/);
    assert.match(dockerfile, /sh \/rebuild-esbuild\.sh "\$TARGETARCH"/);
    assert.match(dockerfile, /COPY --from=esbuild-security \/out \/opt\/rivet-esbuild\//);
    assert.match(dockerfile, /cp \/opt\/rivet-esbuild\/esbuild \/app\/node_modules\/esbuild\/bin\/esbuild/);
    assert.match(dockerfile, /npm install -g npm@11\.21\.1/);
    assert.match(dockerfile, /--save-exact tar@8\.0\.4 undici@6\.29\.1/);
    assert.match(dockerfile, /node \/opt\/rivet\/pin-package-manager-tar\.mjs/);
    assert.match(dockerfile, /--prefix \/tmp\/rivet-npm-security[^\n]+undici@6\.29\.1/);
    assert.match(dockerfile, /node \/opt\/rivet\/harden-package-manager-caches\.mjs npm/);
    assert.match(dockerfile, /node \/tmp\/verify-runtime-dependencies\.mjs npm/);
    assert.match(dockerfile, /cp -a \/opt\/rivet-esbuild\/@esbuild\/\. \/app\/node_modules\/@esbuild\//);
    assert.match(dockerfile, /remove-dependency-test-fixtures\.mjs \/app\/node_modules/);
    assert.match(dockerfile, /normalize-runtime-dependencies\.mjs \/app\/node_modules/);
    assert.match(dockerfile, /cp -al \/app\/node_modules \/runtime-dependencies\/app\//);
    assert.match(dockerfile, /utimesSync\('\/runtime-dependencies\/app', 0, 0\)/);
    assert.match(
      dockerfile,
      /yarn config set supportedArchitectures --json '\{"os":\["current"\],"cpu":\["current"\],"libc":\["current"\]\}'/,
    );
    assert.match(dockerfile, /sh \/rebuild-esbuild\.sh "\$TARGETARCH" runtime/);
    assert.match(dockerfile, /FROM scratch AS runtime-dependencies/);
    assert.match(dockerfile, /FROM dependencies AS runtime-build/);
    assert.match(dockerfile, /FROM runtime-build AS builder/);
    const runtimeBuild = dockerfile
      .split('FROM dependencies AS runtime-build')[1]
      .split('FROM runtime-build AS builder')[0];
    assert.match(runtimeBuild, /COPY packages\/core \.\/packages\/core/);
    assert.match(runtimeBuild, /COPY packages\/node \.\/packages\/node/);
    assert.doesNotMatch(runtimeBuild, /COPY packages \.\/packages/);
    assert.match(dockerfile, /COPY --link --from=runtime-dependencies --chown=10001:10001 \/ \//);
  }
}
const apiDockerfile = read('deploy/studio-server/images/api/Dockerfile');
assert.match(apiDockerfile, /pnpm@10\.34\.8/);
const janitorDockerfile = read('deploy/studio-server/images/janitor/Dockerfile');
const janitorBases = [...janitorDockerfile.matchAll(/^FROM (node:[^\s]+)/gm)];
assert.ok(janitorBases.length && janitorBases.every((match) => match[1] === runtimeNodeImage));
assert.match(janitorDockerfile, /USER 10001:10001/);

const actorDockerfile = read('deploy/studio-server/images/qualification/Dockerfile');
const actorGlobPruning = actorDockerfile.indexOf('node /tmp/remove-runtime-build-globs.mjs /app/node_modules');
assert.ok(
  actorGlobPruning > actorDockerfile.indexOf('yarn workspace @valerypopoff/rivet-studio-server-web run build'),
  'Qualification must retain build globs through its final compilation, then omit them from the runtime.',
);
assert.match(actorDockerfile, /for modules in \/app\/packages\/\*\/node_modules/);
assert.match(actorDockerfile, /node \/tmp\/remove-runtime-build-globs\.mjs "\$modules" \|\| exit 1/);
const apiRuntimeStart = apiDockerfile.lastIndexOf('\nFROM ');
for (const [label, stage] of [
  ['API dependencies', apiDockerfile.slice(0, apiRuntimeStart)],
  ['API runtime', apiDockerfile.slice(apiRuntimeStart)],
  ['qualification toolchain', actorDockerfile.slice(0, actorDockerfile.indexOf('\nFROM qualification-toolchain'))],
]) {
  for (const packageName of ['git', 'git-init-template']) {
    assert.ok(
      stage
        .match(/^RUN apk add --no-cache[^\n]*/gm)
        ?.some((install) => install.includes(`'${packageName}>=2.54.1-r0'`)),
      `${label}: require patched ${packageName} in its own APK layer; Docker caches unversioned installs.`,
    );
  }
}
assert.ok(actorDockerfile.includes(`FROM --platform=$BUILDPLATFORM ${esbuildCompilerImage} AS esbuild-security`));
assert.ok(actorDockerfile.includes(`FROM ${runtimeNodeImage}`));
const actorPackageInstall = actorDockerfile.match(/^RUN apk add --no-cache[^\n]*/m)?.[0] ?? '';
for (const floor of ['libxslt>=1.1.43-r4', 'libxml2>=2.13.9-r5', 'libfontenc>=1.1.10-r0']) {
  assert.ok(actorPackageInstall.includes(`'${floor}'`), `Qualification toolchain must install ${floor}.`);
}
assert.match(actorDockerfile, /COPY source\/deploy\/studio-server\/images\/lib\/rebuild-esbuild\.sh/);
assert.match(actorDockerfile, /sh \/rebuild-esbuild\.sh "\$TARGETARCH"/);
assert.match(actorDockerfile, /COPY --from=esbuild-security --chown=10001:10001 \/out\/@esbuild/);
assert.match(
  actorDockerfile,
  /COPY --from=esbuild-security --chown=10001:10001 \/out\/esbuild \/app\/node_modules\/esbuild\/bin\/esbuild/,
);
assert.match(actorDockerfile, /npm install -g npm@11\.21\.1/);
assert.match(actorDockerfile, /--save-exact tar@8\.0\.4 undici@6\.29\.1/);
assert.match(actorDockerfile, /node \/opt\/rivet\/pin-package-manager-tar\.mjs/);
assert.match(actorDockerfile, /--prefix \/tmp\/rivet-npm-security[^\n]+undici@6\.29\.1/);
assert.match(actorDockerfile, /node \/opt\/rivet\/harden-package-manager-caches\.mjs npm/);
for (const [label, dockerfile, managers] of [
  ['API', apiDockerfile, 'npm pnpm'],
  ['executor', read('deploy/studio-server/images/executor/Dockerfile'), 'npm'],
  ['qualification', actorDockerfile, 'npm'],
]) {
  assert.ok(
    dockerfile.includes(`node /opt/rivet/remove-package-manager-windows-globs.mjs ${managers}`),
    `${label}: omit the reviewed Windows-only native-build glob packages from Linux image copies.`,
  );
  assert.match(
    dockerfile,
    /COPY [^\n]+package-manager-tar-consumers\.mjs \/opt\/rivet\/package-manager-tar-consumers\.mjs/,
  );
  assert.ok(
    dockerfile.includes(`node /opt/rivet/pin-package-manager-tar.mjs ${managers}`),
    `${label}: pin every retained package-manager tar copy.`,
  );
  assert.ok(
    dockerfile.includes('verify-package-manager-tar.mjs,target=/tmp/verify-package-manager-tar.mjs,readonly'),
    `${label}: retain the final-image archive, integrity and native-header checks.`,
  );
}
assert.match(actorDockerfile, /node \/tmp\/verify-runtime-dependencies\.mjs npm/);
assert.ok(
  actorDockerfile.indexOf('rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx') >
    actorDockerfile.indexOf('node /tmp/verify-runtime-dependencies.mjs npm'),
  'Qualification must retain npm through build verification, then omit its unused runtime dependency tree.',
);
assert.match(actorDockerfile, /USER 10001:10001\s+RUN test ! -e \/usr\/local\/lib\/node_modules\/npm/);
assert.match(actorDockerfile, /test "\$\(yarn --version\)" = 4\.17\.1/);
assert.ok(actorDockerfile.includes(`FROM --platform=$BUILDPLATFORM ${esbuildCompilerImage} AS helm-security`));
assert.match(actorDockerfile, /sh \/rebuild-helm\.sh "\$TARGETARCH"/);
assert.match(actorDockerfile, /COPY --from=helm-security \/out\/helm \/usr\/local\/bin\/helm/);
assert.match(read('deploy/studio-server/images/qualification/rebuild-helm.sh'), /version=3\.22\.1/);
assert.match(read('deploy/studio-server/images/qualification/rebuild-helm.sh'), /go build[^\n]+-mod=readonly/);
assert.match(
  read('deploy/studio-server/images/qualification/rebuild-helm.sh'),
  /-o \/out\/helm helm\.sh\/helm\/v3\/cmd\/helm/,
);
assert.match(actorDockerfile, /COPY source\/deploy\/studio-server\/images\/qualification\/helm \/helm-policy/);
const helmPolicy = read('deploy/studio-server/images/qualification/helm/go.mod');
assert.match(helmPolicy, /tool helm\.sh\/helm\/v3\/cmd\/helm/);
assert.match(helmPolicy, /helm\.sh\/helm\/v3 v3\.22\.1/);
assert.match(helmPolicy, /golang\.org\/x\/net v0\.62\.0/);
assert.ok(
  actorDockerfile.indexOf('ARG SOURCE_SHA') > actorDockerfile.indexOf('USER 10001:10001'),
  'Source revisions must not invalidate independent tool-install layers',
);
assert.ok(actorDockerfile.includes(`FROM --platform=$BUILDPLATFORM ${esbuildCompilerImage} AS kubectl-security`));
assert.match(actorDockerfile, /sh \/rebuild-kubectl\.sh "\$TARGETARCH"/);
assert.match(actorDockerfile, /COPY --from=kubectl-security \/out\/kubectl \/usr\/local\/bin\/kubectl/);
const kubectlPolicy = read('deploy/studio-server/images/qualification/kubectl/go.mod');
assert.match(kubectlPolicy, /tool k8s\.io\/kubernetes\/cmd\/kubectl/);
assert.match(kubectlPolicy, /k8s\.io\/kubernetes v1\.36\.6/);
assert.match(kubectlPolicy, /golang\.org\/x\/net v0\.62\.0/);
assert.match(kubectlPolicy, /golang\.org\/x\/text v0\.43\.0/);
assert.doesNotMatch(read('deploy/studio-server/images/qualification/rebuild-kubectl.sh'), /go (?:get|mod tidy)/);
assert.match(actorDockerfile, /AS qualification-toolchain/);
assert.match(actorDockerfile, /node \/opt\/rivet\/verify-toolchain\.mjs/);
assert.ok(
  actorDockerfile.indexOf('node /opt/rivet/verify-toolchain.mjs') <
    actorDockerfile.indexOf('COPY --chown=10001:10001 source /app'),
);
const esbuildVersion = JSON.parse(read('package.json')).resolutions.esbuild;
assert.ok(
  read('deploy/studio-server/images/lib/rebuild-esbuild.sh')
    .replaceAll('\r\n', '\n')
    .includes(`version=${esbuildVersion}\n`),
);
assert.deepEqual(
  asArray(imageJobs['managed-kubernetes-release-gate'].needs),
  ['build-and-push', 'release-manifest', 'scan-images'],
  'The Kubernetes compatibility gate must consume the same manifest-bound predecessor that the candidate records.',
);
assert.deepEqual(asArray(imageJobs['managed-kubernetes-provider-gate'].needs), ['build-and-push']);
const branchFreshness = findStep(
  imageJobs['promote-images'],
  'Confirm branch still points to this release',
  'Image promotion job',
);
assert.equal(branchFreshness.id, 'branch_freshness');
assert.match(
  String(branchFreshness.if),
  /github\.ref_type == 'branch'/,
  'Image promotion freshness must protect every mutable branch alias.',
);
assert.match(
  branchFreshness.run,
  /git ls-remote origin "\$GITHUB_REF"/,
  'Image promotion must re-read the current branch head immediately before alias publication.',
);
assert.match(
  branchFreshness.run,
  /"\$GITHUB_REF" == 'refs\/heads\/staging'[\s\S]*?exit 1/,
  'A superseded staging run must fail instead of looking like a successful VM candidate.',
);
for (const stepName of [
  'Promote Complete Image Set',
  'Attest promoted release manifest',
  'Publish immutable release manifest',
  'Upload promoted release manifest',
]) {
  assert.match(
    String(findStep(imageJobs['promote-images'], stepName, 'Image promotion job').if),
    /steps\.branch_freshness\.outputs\.current == 'true'/,
    `${stepName} must not run for a stale branch release.`,
  );
}
assert.match(
  String(findStep(imageJobs['promote-images'], 'Advance durable production release pointer', 'Image promotion job').if),
  /github\.ref == 'refs\/heads\/main'.*steps\.branch_freshness\.outputs\.current == 'true'/,
  'Staging promotion must never advance the durable production pointer.',
);
assert.match(
  findActionStep(
    imageJobs['promote-images'],
    'docker/metadata-action@c299e40c65443455700f0fdfc63efafe5b349051',
    'Image promotion job',
  ).with.tags,
  /type=raw,value=latest,enable=\$\{\{ github\.ref == 'refs\/heads\/main' \}\}/,
  'Staging promotion must never retag production latest images.',
);
const candidatePredecessor = findStep(
  imageJobs['release-manifest'],
  'Resolve exact production predecessor',
  'Candidate release-manifest job',
);
assert.match(candidatePredecessor.run, /release-manifest-oci\.mjs pull/);
assert.match(
  candidatePredecessor.run,
  /"\$GITHUB_REF" == refs\/heads\/\* && "\$GITHUB_REF" != 'refs\/heads\/main'/,
  'A staging push must not repair or bootstrap the durable production lineage.',
);
assert.match(candidatePredecessor.run, /allow_release_lineage_bootstrap/i);
assert.match(
  findStep(haScenario, 'Resolve manifest-bound predecessor API image', 'Managed Kubernetes release gate').run,
  /\.lineage\.predecessor\.images\.api\.digest/,
  'The compatibility rehearsal must use the exact API digest bound into the candidate manifest.',
);
assert.doesNotMatch(
  findStep(haScenario, 'Resolve manifest-bound predecessor API image', 'Managed Kubernetes release gate').run,
  /api:latest/,
  'A mutable API alias must not authorize predecessor compatibility.',
);
const haGate = findStep(haScenario, 'Run HA Kubernetes Gate', 'Managed Kubernetes release gate');
assert.equal(haGate.env.RIVET_K8S_RELEASE_GATE_CONTEXT, '${{ env.RIVET_HA_CONTEXT }}');
assert.equal(haGate.env.RIVET_K8S_RELEASE_GATE_ALLOW_CONTEXT, '${{ env.RIVET_HA_CONTEXT }}');
assert.match(haGate.run, /\.lineage\.predecessor\.manifestDigest/);
assert.match(haGate.run, /kubernetes-ha-release-gate\.mjs scenario/);
assert.match(
  haGate.run,
  /^\s*yarn node deploy\/studio-server\/scripts\/kubernetes-ha-release-gate\.mjs scenario "\$RIVET_HA_SCENARIO"\s*$/m,
  'The HA gate imports workspace dependencies and must run with Yarn PnP resolution, not bare node.',
);
assert.doesNotMatch(haGate.run, /:production|allow-missing/);
assert.equal(
  findStep(imageJobs['managed-kubernetes-ha-evidence'], 'Upload HA Release Evidence', 'Managed Kubernetes release gate')
    .with['if-no-files-found'],
  'error',
);
assert.match(
  findStep(imageJobs['promote-images'], 'Attest promoted release manifest', 'Image promotion job').run,
  /--ha-evidence artifacts\/studio-server-ha-evidence\/ha-evidence\.json/,
);
const promotionSteps = imageJobs['promote-images'].steps.map((step) => step.name);
assert.ok(
  promotionSteps.indexOf('Attest promoted release manifest') <
    promotionSteps.indexOf('Publish immutable release manifest') &&
    promotionSteps.indexOf('Publish immutable release manifest') <
      promotionSteps.indexOf('Promote Complete Image Set') &&
    promotionSteps.indexOf('Promote Complete Image Set') <
      promotionSteps.indexOf('Advance durable production release pointer'),
  'Promotion must validate lineage, publish immutable evidence, promote the image set, and advance the production pointer last.',
);
const lineageAdvance = findStep(
  imageJobs['promote-images'],
  'Advance durable production release pointer',
  'Image promotion job',
);
assert.match(String(lineageAdvance.if), /github\.ref == 'refs\/heads\/main'/);
assert.match(lineageAdvance.run, /release-manifest-oci\.mjs retag/);
assert.ok(images.workflow.on.push.paths.length > 0, 'Main image builds must be path-gated.');
assert.ok(images.workflow.on.schedule, 'Weekly full image verification must remain configured.');
assert.equal(
  findStep(haScenario, 'Upload Managed Kubernetes Gate Artifacts', 'Managed Kubernetes release gate').with?.name,
  'managed-kubernetes-release-gate-${{ inputs.scenario }}-${{ github.run_id }}-${{ github.run_attempt }}',
  'Managed Kubernetes release-gate diagnostics must remain distinct per workflow attempt.',
);
const proofMatrix = haScenario;
const prepareHaRunner = findStep(proofMatrix, 'Prepare disposable runner disk space', 'HA matrix');
assert.equal(prepareHaRunner.run, 'node deploy/studio-server/scripts/prepare-ha-kind-runner.mjs');
assert.equal(prepareHaRunner.env?.RIVET_HA_RUNNER_ENVIRONMENT, '${{ runner.environment }}');
assert.equal(prepareHaRunner['timeout-minutes'], 5);
assert.equal(prepareHaRunner.if, "${{ env.RIVET_HA_DEFERRED != 'true' }}");
assert.ok(
  proofMatrix.steps.indexOf(prepareHaRunner) <
    proofMatrix.steps.indexOf(findStep(proofMatrix, 'Create Disposable Kind Cluster', 'HA matrix')),
  'Prepare the disposable runner before creating the cluster.',
);
for (const context of ['kind-rivet-managed-release', 'kind-rivet-ha-lost-acknowledgement', 'kind-rivet-ha-lease-loss'])
  assert.ok(proofMatrix.env.RIVET_HA_CONTEXT.includes(context));
const haBrowserDependencies = findStep(proofMatrix, 'Prepare HA browser dependencies', 'HA matrix');
assert.equal(haBrowserDependencies.run, 'yarn node scripts/ci/ha-browser-runtime.mjs');
assert.equal(haBrowserDependencies['timeout-minutes'], 3);
assert.ok(
  proofMatrix.steps.indexOf(findStep(proofMatrix, 'Install Workspace Dependencies', 'HA matrix')) <
    proofMatrix.steps.indexOf(haBrowserDependencies),
);
assert.ok(
  proofMatrix.steps.indexOf(haBrowserDependencies) <
    proofMatrix.steps.indexOf(findStep(proofMatrix, 'Prepare browser runtime', 'HA matrix')),
);
assert.ok(
  proofMatrix.steps.indexOf(haBrowserDependencies) <
    proofMatrix.steps.indexOf(findStep(proofMatrix, 'Create Disposable Kind Cluster', 'HA matrix')),
);
for (const name of [
  'Verify hard-spread scheduling with tainted nodes',
  'Prepare browser runtime',
  'Prepare HA browser dependencies',
])
  assert.equal(
    findStep(proofMatrix, name, 'HA scenario').if,
    "${{ env.RIVET_HA_DEFERRED != 'true' && (inputs.scenario == 'upgrade') }}",
  );
assert.match(findStep(proofMatrix, 'Delete Disposable Kind Cluster', 'HA matrix').run, /ha-kind-cluster\.mjs cleanup/);
assert.match(findStep(proofMatrix, 'Delete Disposable Kind Cluster', 'HA matrix').if, /always\(\)/);
assert.equal(
  findStep(proofMatrix, 'Upload HA Scenario Observations', 'HA matrix').with.name,
  'studio-server-ha-scenario-${{ inputs.scenario }}-${{ github.run_id }}-${{ github.run_attempt }}',
);
const assembly = imageJobs['managed-kubernetes-ha-evidence'];
assert.equal(assembly.name, 'managed-kubernetes-release-gate', 'Keep the stable required-check identity.');
assert.match(assembly.if, /always\(\)/, 'The required aggregate check must fail, not skip, after a scenario failure.');
assert.match(
  findStep(assembly, 'Require every HA scenario and its cleanup', 'HA assembler').run,
  /ha-candidate-admission\.mjs check-results/,
);
assert.deepEqual(assembly.needs, [
  'release-manifest',
  'managed-kubernetes-release-gate',
  'managed-kubernetes-early-upgrade',
  'managed-kubernetes-upgrade',
]);
const reportDownloads = assembly.steps.filter((step) =>
  String(step.with?.name).startsWith('studio-server-ha-scenario-'),
);
assert.deepEqual(
  reportDownloads.map((step) => step.with.name),
  ['upgrade', 'lostAcknowledgement', 'leaseLoss'].map(
    (s) => `studio-server-ha-scenario-${s}-\${{ github.run_id }}-\${{ github.run_attempt }}`,
  ),
);
assert.ok(
  reportDownloads.every((step) => !step.with.pattern && !step.with['run-id']),
  'HA assembly uses exact current-run artifacts, never latest/pattern lookup.',
);
assert.match(
  findStep(assembly, 'Assemble exact HA evidence', 'HA assembler').run,
  /yarn node .*kubernetes-ha-release-gate\.mjs assemble/,
);
assert.deepEqual(
  findStep(proofMatrix, 'Upload Managed Kubernetes Gate Artifacts', 'HA diagnostics').with.path.trim().split(/\s+/),
  [
    'artifacts/kubernetes-managed-release-gate',
    'artifacts/kubernetes-ha-release-gate',
    'artifacts/ha-scheduling',
    'artifacts/ha-cluster-receipt.json',
    'artifacts/ci-retained-lifecycle/results/ci-retained-lifecycle.json',
    'artifacts/ci-retained-lifecycle/results/ci-retained-failure.json',
    'artifacts/ci-retained-lifecycle/results/ci-retained-settlement.json',
    'artifacts/ci-retained-lifecycle/actor.json',
  ],
  'Private kubeconfigs and broad artifact roots must never be uploaded.',
);
assert.equal(
  findStep(
    imageJobs['managed-kubernetes-provider-gate'],
    'Upload Managed Kubernetes Provider Gate Artifacts',
    'Managed Kubernetes provider gate',
  ).with?.name,
  'managed-kubernetes-provider-gate-${{ github.run_id }}-${{ github.run_attempt }}',
  'Managed Kubernetes provider-gate diagnostics must remain distinct per workflow attempt.',
);
assert.ok(
  imageJobs['managed-kubernetes-capacity-gate'],
  'Image workflow must expose the protected published-capacity gate.',
);
assert.match(
  String(imageJobs['managed-kubernetes-provider-gate'].if),
  /run_managed_kubernetes_capacity_gate/,
  'The provider gate must deploy immutable candidate images before the capacity gate runs.',
);
assert.match(
  String(imageJobs['managed-kubernetes-provider-gate'].if),
  /run_managed_kubernetes_capacity_observe/,
  'The provider gate must deploy immutable candidate images before the capacity observation runs.',
);
assert.match(
  String(imageJobs['managed-kubernetes-provider-gate'].if),
  /!\(inputs\.run_managed_kubernetes_capacity_gate == true && inputs\.run_managed_kubernetes_capacity_observe == true\)/,
  'Conflicting capacity observation and certificate inputs must not deploy protected staging.',
);
assert.deepEqual(
  asArray(imageJobs['managed-kubernetes-capacity-gate'].needs),
  ['build-and-push', 'managed-kubernetes-provider-gate'],
  'The capacity gate must run only after the candidate images are built and deployed to protected staging.',
);
assert.equal(
  imageJobs['managed-kubernetes-capacity-gate'].environment?.name,
  'rivet-managed-staging',
  'The capacity gate must remain protected by the staging environment.',
);
assert.match(
  String(imageJobs['managed-kubernetes-capacity-gate'].if),
  /workflow_dispatch.*run_managed_kubernetes_capacity_gate.*run_managed_kubernetes_capacity_observe/,
  'The capacity runner must run only when one manual capacity mode is requested.',
);
assert.equal(
  imageJobs['managed-kubernetes-capacity-gate'].env?.RIVET_K8S_CAPACITY_GATE_CONFIRM,
  'certify-staging',
  'The capacity gate must supply its exact staging acknowledgement.',
);
assert.match(
  String(imageJobs['managed-kubernetes-capacity-gate'].env?.RIVET_K8S_CAPACITY_GATE_MODE),
  /run_managed_kubernetes_capacity_gate.*certify.*observe/,
  'The capacity runner must select certify only for the certificate input and observe otherwise.',
);
assert.match(
  String(
    findStep(
      imageJobs['managed-kubernetes-capacity-gate'],
      'Run Published Endpoint Capacity',
      'Managed Kubernetes capacity gate',
    ).run,
  ),
  /studio-server:verify:kubernetes:managed-capacity/,
  'The capacity gate must run the canonical bounded published-endpoint command.',
);
assert.match(
  findStep(
    imageJobs['managed-kubernetes-capacity-gate'],
    'Upload Published Capacity Evidence',
    'Managed Kubernetes capacity gate',
  ).with?.name,
  /managed-kubernetes-capacity-.*github\.run_id.*github\.run_attempt/,
  'Capacity evidence must distinguish observation and certificate attempts.',
);
assert.match(
  String(
    findStep(
      imageJobs['managed-kubernetes-capacity-gate'],
      'Generate Capacity Calibration Review',
      'Managed Kubernetes capacity gate',
    ).run,
  ),
  /kubernetes-published-capacity-review\.mjs.*capacity-report\.json.*capacity-review\.md/s,
  'Every capacity attempt must emit a sanitized review artifact even after a runner failure.',
);
assert.match(
  String(
    findStep(
      imageJobs['managed-kubernetes-capacity-gate'],
      'Generate Capacity Calibration Review',
      'Managed Kubernetes capacity gate',
    ).if,
  ),
  /always\(\)/,
  'Capacity review generation must run after a capacity-command failure.',
);
assert.match(
  String(
    findStep(
      imageJobs['managed-kubernetes-capacity-gate'],
      'Upload Published Capacity Evidence',
      'Managed Kubernetes capacity gate',
    ).if,
  ),
  /always\(\)/,
  'Capacity evidence upload must retain diagnostic review output after a capacity-command failure.',
);
assert.match(
  String(
    findStep(
      imageJobs['managed-kubernetes-capacity-gate'],
      'Validate Capacity Run Selection',
      'Managed Kubernetes capacity gate',
    ).run,
  ),
  /either the capacity certificate or capacity observation run, not both/,
  'The capacity runner must fail closed when both manual modes are selected.',
);
assert.match(
  promotionCondition,
  /needs\.managed-kubernetes-capacity-gate\.result/,
  'Image promotion must depend on an explicitly requested capacity certificate.',
);
assert.match(
  promotionCondition,
  /run_managed_kubernetes_capacity_observe != true/,
  'An observe-only capacity run must never publish candidate image aliases.',
);
assert.ok(
  imageJobs['managed-kubernetes-evaluation-gate'],
  'Image workflow must expose the protected hosted-Evaluation certificate.',
);
assert.match(
  String(imageJobs['managed-kubernetes-provider-gate'].if),
  /run_managed_kubernetes_evaluation_gate/,
  'The provider gate must deploy immutable candidate images before the hosted-Evaluation certificate runs.',
);
assert.match(
  String(imageJobs['managed-kubernetes-provider-gate'].if),
  /run_managed_kubernetes_evaluation_joint_capacity_gate/,
  'The provider gate must deploy immutable candidate images before the joint Evaluation/capacity certificate runs.',
);
assert.deepEqual(
  asArray(imageJobs['managed-kubernetes-evaluation-gate'].needs),
  ['build-and-push', 'managed-kubernetes-provider-gate', 'managed-kubernetes-capacity-gate'],
  'The hosted-Evaluation certificate must wait for the provider gate and any selected capacity certificate.',
);
assert.match(
  String(imageJobs['managed-kubernetes-evaluation-gate'].if),
  /always\(\)[\s\S]*run_managed_kubernetes_evaluation_gate[\s\S]*run_managed_kubernetes_evaluation_joint_capacity_gate[\s\S]*run_managed_kubernetes_capacity_observe != true[\s\S]*managed-kubernetes-capacity-gate\.result == 'success'[\s\S]*managed-kubernetes-capacity-gate\.result == 'skipped'/,
  'The hosted-Evaluation certificate must run after a selected certificate, but never silently combine with a capacity observation.',
);
assert.match(
  String(imageJobs['managed-kubernetes-capacity-gate'].if),
  /run_managed_kubernetes_evaluation_joint_capacity_gate != true/,
  'The standalone capacity gate must be skipped when the joint certificate owns the capacity study.',
);
assert.equal(
  imageJobs['managed-kubernetes-evaluation-gate'].environment?.name,
  'rivet-managed-staging',
  'The hosted-Evaluation certificate must remain protected by the staging environment.',
);
for (const jobName of [
  'managed-kubernetes-provider-gate',
  'managed-kubernetes-capacity-gate',
  'managed-kubernetes-evaluation-gate',
]) {
  assert.equal(
    imageJobs[jobName].concurrency?.group,
    'rivet-managed-staging-certificates',
    `${jobName} must share the exclusive protected-staging mutation lock.`,
  );
  assert.equal(
    imageJobs[jobName].concurrency?.['cancel-in-progress'],
    false,
    `${jobName} must never cancel an in-flight protected staging certificate.`,
  );
}
assert.equal(
  imageJobs['managed-kubernetes-evaluation-gate'].env?.RIVET_K8S_EVALUATION_GATE_CONFIRM,
  'disrupt-staging-editor-backend',
  'The co-located hosted-Evaluation certificate must explicitly acknowledge editor-backend disruption.',
);
assert.match(
  String(imageJobs['managed-kubernetes-evaluation-gate'].env?.RIVET_K8S_EVALUATION_JOINT_CAPACITY_CONFIRM),
  /run_managed_kubernetes_evaluation_joint_capacity_gate.*certify-joint-public-evaluation-capacity/,
  'The joint certificate must supply its separate exact acknowledgement only when requested.',
);
assert.match(
  String(
    findStep(
      imageJobs['managed-kubernetes-provider-gate'],
      'Validate Managed Kubernetes Certificate Selection',
      'Managed Kubernetes provider gate',
    ).run,
  ),
  /joint capacity certificate requires run_managed_kubernetes_evaluation_gate=true[\s\S]*replaces the separate capacity gate or observation run/s,
  'The joint input must fail closed before the provider gate can mutate staging unless the durable Evaluation certificate is selected alone.',
);
assert.match(
  String(
    findStep(
      imageJobs['managed-kubernetes-evaluation-gate'],
      'Generate Joint Capacity Calibration Review',
      'Managed Kubernetes hosted-Evaluation gate',
    ).run,
  ),
  /kubernetes-published-capacity-review\.mjs.*published-capacity\/capacity-report\.json.*published-capacity\/capacity-review\.md/s,
  'A joint certificate must retain the same sanitized capacity review as the standalone capacity gate.',
);
assert.match(
  String(
    findStep(
      imageJobs['managed-kubernetes-evaluation-gate'],
      'Certify Hosted Evaluation Durability',
      'Managed Kubernetes hosted-Evaluation gate',
    ).run,
  ),
  /studio-server:verify:kubernetes:managed-evaluations/,
  'The hosted-Evaluation certificate must run the canonical durable worker-loss command.',
);
assert.equal(
  findStep(
    imageJobs['managed-kubernetes-evaluation-gate'],
    'Upload Hosted Evaluation Evidence',
    'Managed Kubernetes hosted-Evaluation gate',
  ).with?.name,
  'managed-kubernetes-evaluation-gate-${{ github.run_id }}-${{ github.run_attempt }}',
  'Hosted-Evaluation evidence must remain distinct per workflow attempt.',
);
const hostedEvaluationEvidenceUpload = findStep(
  imageJobs['managed-kubernetes-evaluation-gate'],
  'Upload Hosted Evaluation Evidence',
  'Managed Kubernetes hosted-Evaluation gate',
);
assert.match(
  String(hostedEvaluationEvidenceUpload.with?.path),
  /hosted-evaluations[\s\S]*published-capacity/,
  'Joint evidence upload must retain both hosted lifecycle and child capacity evidence.',
);
assert.match(
  promotionCondition,
  /needs\.managed-kubernetes-evaluation-gate\.result/,
  'Image promotion must depend on an explicitly requested hosted-Evaluation certificate.',
);

const reusableDesktop = parseWorkflow('.github/workflows/desktop-release.yml');
const reusableJobs = reusableDesktop.workflow.jobs;
assert.equal(
  reusableDesktop.workflow.on.workflow_call.inputs.allow_docs_only.default,
  false,
  'Stable/manual callers keep the full native-release behavior by default.',
);
const desktopPlan = reusableJobs['release-plan'];
assert.equal(desktopPlan.permissions.contents, 'read');
assert.equal(findActionStep(desktopPlan, 'actions/checkout@v6', 'Desktop planning').with['fetch-depth'], 1);
const desktopPlanStep = findStep(
  desktopPlan,
  'Select native build or documentation-only publication',
  'Desktop planning',
);
assert.equal(desktopPlanStep.run, 'node scripts/ci/desktop-release-plan.mjs');
assert.equal(desktopPlanStep.env.ALLOW_DOCS_ONLY, '${{ inputs.allow_docs_only }}');
for (const jobName of ['build-desktop-web', 'verify-ai-graph-builder-assets']) {
  assert.equal(reusableJobs[jobName].needs, 'release-plan');
  assert.match(reusableJobs[jobName].if, /needs\.release-plan\.outputs\.native == 'true'/);
}
const pagesGate = reusableJobs['publish-pages'].if;
assert.match(pagesGate, /always\(\)/);
assert.match(pagesGate, /!cancelled\(\)/, 'Skipped native jobs must not make canceled runs publish.');
assert.match(pagesGate, /needs\.release-plan\.result == 'success'/);
assert.match(pagesGate, /needs\.build-docs\.result == 'success'/);
for (const jobName of ['build-desktop-web', 'verify-ai-graph-builder-assets', 'build-windows', 'build-macos']) {
  assert.ok(pagesGate.includes(`needs.${jobName}.result == 'success'`));
  assert.ok(pagesGate.includes(`needs.${jobName}.result == 'skipped'`));
}
const docsReuse = findStep(
  reusableJobs['publish-pages'],
  'Preserve published desktop downloads for documentation-only update',
  'Docs-only Pages',
);
assert.match(docsReuse.if, /asset_freshness.*true.*native == 'false'/);
assert.equal(docsReuse.env.REUSE_PUBLISHED_DESKTOP_RELEASE, '1');
assert.equal(docsReuse.env.PRESERVED_DESKTOP_COMMIT, '${{ needs.release-plan.outputs.desktop_commit }}');
for (const name of [
  'Publish desktop release assets',
  'Add release downloads to docs site',
  'Download Windows bundles',
  'Download Apple Silicon macOS bundles',
  'Download Intel macOS bundles',
]) {
  assert.match(
    findStep(reusableJobs['publish-pages'], name, 'Native desktop publication').if,
    /needs\.release-plan\.outputs\.native == 'true'/,
  );
}
for (const buildJob of ['build-desktop-web', 'build-docs']) {
  assert.equal(
    reusableJobs[buildJob].needs,
    'release-plan',
    `${buildJob} must run concurrently after release planning.`,
  );
}
const desktopWebUpload = findStep(
  reusableJobs['build-desktop-web'],
  'Upload desktop frontend',
  'Desktop frontend producer',
);
assert.equal(desktopWebUpload.with?.name, 'rivet-${{ inputs.channel }}-desktop-web-${{ github.sha }}');
assert.equal(desktopWebUpload.with?.overwrite, true);
assert.equal(desktopWebUpload.with?.['if-no-files-found'], 'error');
assert.ok(
  reusableJobs['build-desktop-web'].steps.findIndex((step) => step.name === 'Verify exact Build frontend') <
    reusableJobs['build-desktop-web'].steps.indexOf(desktopWebUpload),
);
const buildFrontendUpload = findStep(
  buildJobs['frontend-build'],
  'Upload desktop frontend',
  'Single frontend producer',
);
assert.equal(buildFrontendUpload.with.name, 'rivet-desktop-web-${{ github.sha }}');
assert.equal(buildFrontendUpload.with.overwrite, true);
assert.equal(buildFrontendUpload.with['if-no-files-found'], 'error');
assert.equal(buildFrontendUpload.if, "github.event_name == 'push'", 'PRs must not publish unused release handoffs.');
assert.equal(
  findStep(buildJobs['frontend-build'], 'Seal desktop frontend artifact', 'Single frontend producer').run,
  'node scripts/ci/desktop-web-artifact.mjs create',
);
assert.ok(
  !reusableJobs['build-desktop-web'].steps.some((step) => /rivet-app run build/.test(step.run ?? '')),
  'Desktop Release must not compile a second frontend.',
);
assert.equal(reusableJobs['build-desktop-web'].permissions.actions, 'read');
assert.equal(reusableJobs['build-desktop-web'].permissions.contents, 'read');
const exactFrontend = findStep(
  reusableJobs['build-desktop-web'],
  'Download exact Build frontend',
  'Exact run consumer',
);
assert.equal(exactFrontend.with['run-id'], '${{ steps.build.outputs.run_id }}');
assert.equal(exactFrontend.with['artifact-ids'], '${{ steps.build.outputs.artifact_id }}');
assert.equal(exactFrontend.with['github-token'], '${{ github.token }}');
assert.equal(exactFrontend.with.path, 'packages/app');
const publicationSteps = reusableJobs['publish-pages'].steps;
const successfulBuild = findStep(
  reusableJobs['publish-pages'],
  'Require successful exact Build before publication',
  'Publication safety',
);
assert.equal(successfulBuild.run, 'node scripts/ci/desktop-build-evidence.mjs validated');
assert.equal(successfulBuild.env.BUILD_RUN_ID, '${{ needs.build-desktop-web.outputs.build_run_id }}');
assert.equal(successfulBuild.env.BUILD_RUN_ATTEMPT, '${{ needs.build-desktop-web.outputs.build_run_attempt }}');
assert.equal(successfulBuild.if, "steps.freshness.outputs.current == 'true'");
assert.equal(successfulBuild['continue-on-error'], undefined, 'A failed Build gate must stop all publication.');
const assetFreshness = findStep(
  reusableJobs['publish-pages'],
  'Confirm release is still current before publishing assets',
  'Post-wait branch freshness',
);
assert.ok(
  publicationSteps.indexOf(successfulBuild) < publicationSteps.indexOf(assetFreshness),
  'Recheck the branch after waiting for Build; manual releases can become stale during that wait.',
);
for (const name of [
  'Publish desktop release assets',
  'Add release downloads to docs site',
  'Preserve published desktop downloads for documentation-only update',
  'Upload Pages artifact',
]) {
  const step = findStep(reusableJobs['publish-pages'], name, 'Build-gated publication');
  assert.ok(publicationSteps.indexOf(successfulBuild) < publicationSteps.indexOf(step));
  assert.ok(publicationSteps.indexOf(assetFreshness) < publicationSteps.indexOf(step));
  assert.doesNotMatch(step.if ?? '', /always\(\)|failure\(\)/, 'Publication must retain implicit success gating.');
}
for (const nativeJob of ['build-windows', 'build-macos']) {
  assert.deepEqual(asArray(reusableJobs[nativeJob].needs), ['build-desktop-web']);
  const download = findStep(reusableJobs[nativeJob], 'Download shared desktop frontend', nativeJob);
  assert.equal(download.with?.name, desktopWebUpload.with.name);
  assert.equal(download.with?.path, 'packages/app');
}
assert.match(
  findStep(reusableJobs['build-windows'], 'Build Tauri Windows bundle', 'Windows release').run,
  /--config .*desktop-prebuilt\.conf\.json/,
);
assert.match(findStep(reusableJobs['build-macos'], 'Build Tauri macOS bundle', 'macOS release').run, /--prebuilt-web/);
assert.match(
  JSON.parse(read('.github/desktop-prebuilt.conf.json')).build.beforeBuildCommand,
  /^node .*desktop-web-artifact\.mjs verify && .*prepare:tauri$/,
);
assert.equal(reusableJobs['publish-pages'].concurrency.group, 'rivet-docs-pages');
assertIncludesAll(
  asArray(reusableJobs['publish-pages'].needs),
  ['release-plan', 'verify-ai-graph-builder-assets', 'build-windows', 'build-macos', 'build-docs'],
  'Desktop publication gate',
);
for (const [jobName, stepName] of [
  ['build-windows', 'Upload Windows bundles'],
  ['build-macos', 'Upload macOS bundles'],
  ['build-docs', 'Upload documentation site'],
]) {
  assert.equal(
    findStep(reusableJobs[jobName], stepName, `${jobName} job`).with?.overwrite,
    true,
    `${jobName} must replace its immutable artifact when the build job is re-run.`,
  );
}
assert.deepEqual(
  reusableJobs['build-macos'].strategy.matrix.include.map((entry) => entry.target).sort(),
  ['aarch64-apple-darwin', 'x86_64-apple-darwin'],
  'Desktop releases must build separate native Apple Silicon and Intel macOS bundles.',
);
assert.equal(
  findStep(reusableJobs['build-macos'], 'Build Tauri macOS bundle', 'macOS release job').env?.RIVET_DESKTOP_TARGET,
  '${{ matrix.target }}',
  'macOS release builds must explicitly pass their target to the executor-sidecar build.',
);
assert.match(
  String(findStep(reusableJobs['build-macos'], 'Build Tauri macOS bundle', 'macOS release job').run),
  /build-macos-dmg\.mjs[\s\S]*matrix\.target/,
  'macOS release builds must use the target-specific bounded hdiutil retry wrapper.',
);
assert.equal(
  findActionStep(reusableJobs['build-macos'], 'Swatinem/rust-cache@v2', 'macOS release job').with?.key,
  '${{ matrix.target }}',
  'macOS release builds must keep Rust target caches separate by architecture.',
);
assert.match(
  String(findStep(reusableJobs['build-macos'], 'Verify macOS signing and notarization', 'macOS release job').run),
  /verify-macos-dmg\.sh[\s\S]*matrix\.target/,
  'Each macOS release bundle must be verified against its target architecture.',
);
assert.match(
  reusableDesktop.source,
  /macos-aarch64-bundles[\s\S]*macos-x86_64-bundles/,
  'Desktop publication must collect both native macOS bundle artifacts.',
);
assert.match(reusableDesktop.source, /git ls-remote origin/);
assert.match(reusableDesktop.source, /steps\.freshness\.outputs\.current == 'true'/);
assert.match(
  reusableDesktop.source,
  /id: asset_freshness[\s\S]*Publish desktop release assets[\s\S]*steps\.asset_freshness\.outputs\.current == 'true'/,
  'Desktop release assets must recheck the branch head immediately before publication.',
);
assert.match(
  reusableDesktop.source,
  /id: pages_freshness[\s\S]*Upload Pages artifact[\s\S]*steps\.pages_freshness\.outputs\.current == 'true'/,
  'Pages publication must recheck the branch head immediately before its transaction.',
);

const pagesRetryFreshness = findStep(
  reusableJobs['publish-pages'],
  'Confirm release is still current before retrying Pages',
  'Fresh Pages retry',
);
const pagesRetry = findStep(
  reusableJobs['publish-pages'],
  'Deploy to GitHub Pages (attempt 2 of 2)',
  'Fresh Pages retry',
);
assert.equal(
  pagesRetry.if,
  "steps.retry_freshness.outputs.current == 'true' && steps.deployment_first_attempt.outcome == 'failure'",
);
assert.equal(pagesRetryFreshness.run, assetFreshness.run, 'Every retry must perform a real branch-head check.');
assert.equal(
  pagesRetryFreshness.if,
  "steps.pages_freshness.outputs.current == 'true' && steps.deployment_first_attempt.outcome == 'failure'",
);
assert.ok(
  publicationSteps.indexOf(
    findStep(reusableJobs['publish-pages'], 'Wait for GitHub Pages cancellation to settle', 'Fresh Pages retry'),
  ) < publicationSteps.indexOf(pagesRetryFreshness),
);
assert.ok(publicationSteps.indexOf(pagesRetryFreshness) < publicationSteps.indexOf(pagesRetry));

for (const workflowPath of [
  '.github/workflows/developer-windows-release.yml',
  '.github/workflows/official-windows-release.yml',
]) {
  const caller = parseWorkflow(workflowPath);
  assert.ok(caller.workflow.on.push.paths.length > 0, `${workflowPath} must be path-gated.`);
  if (workflowPath.includes('developer-')) {
    assert.ok(
      caller.workflow.on.push.paths.includes('security/dependency-audit-exceptions.json'),
      'Developer Desktop Release must run after a JavaScript audit exception repair.',
    );
  }
  assert.match(
    String(caller.workflow.concurrency['cancel-in-progress']),
    /github\.event_name == 'push'/,
    `${workflowPath} must cancel only superseded push builds, not manual releases.`,
  );
  assert.match(
    String(caller.workflow.concurrency.group),
    /github\.run_id/,
    `${workflowPath} must keep manual releases out of the push cancellation group.`,
  );
  assert.equal(caller.workflow.jobs.release.uses, './.github/workflows/desktop-release.yml');
  assert.equal(
    caller.workflow.jobs.release.with.allow_docs_only,
    workflowPath.includes('developer-') ? true : undefined,
  );
}

// Runner experiments must be opt-in, nonpublishing and retain native validation.
const desktopDeveloper = parseWorkflow('.github/workflows/developer-windows-release.yml').workflow;
assert.equal(desktopDeveloper.on.workflow_dispatch.inputs.benchmark_macos_intel.type, 'boolean');
assert.equal(desktopDeveloper.on.workflow_dispatch.inputs.benchmark_macos_intel.default, false);
assert.equal(desktopDeveloper.jobs.release.if, '${{ !inputs.benchmark_macos_intel }}');
const desktopBenchmark = desktopDeveloper.jobs['benchmark-macos-intel'];
assert.equal(desktopBenchmark.uses, './.github/workflows/desktop-macos-benchmark.yml');
assert.equal(
  desktopBenchmark.if,
  "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/develop' && inputs.benchmark_macos_intel",
);
const benchmark = parseWorkflow('.github/workflows/desktop-macos-benchmark.yml').workflow;
assert.deepEqual(Object.keys(benchmark.on), ['workflow_call']);
assert.deepEqual(benchmark.permissions, { actions: 'read', contents: 'read' });
assert.deepEqual(desktopBenchmark.permissions, benchmark.permissions);
assert.deepEqual(Object.keys(benchmark.jobs), ['frontend', 'build', 'verify-native-intel']);
assert.equal(
  benchmark.jobs.frontend.if,
  "github.ref == 'refs/heads/develop' && github.event_name == 'workflow_dispatch'",
);
assert.deepEqual(benchmark.jobs.build.strategy.matrix.runner, ['macos-15-intel', 'macos-15']);
assert.equal(benchmark.jobs.build.env.RIVET_DESKTOP_TARGET, 'x86_64-apple-darwin');
assert.equal(benchmark.jobs.build.env.PKG_CACHE_PATH, undefined, 'Runner paths must be resolved inside a step');
assert.match(
  findStep(benchmark.jobs.build, 'Record toolchain and verify Intel execution', 'macOS benchmark').run,
  /echo "PKG_CACHE_PATH=\$benchmark_pkg_cache" >> "\$GITHUB_ENV"/,
);
assert.ok(!benchmark.jobs.build.steps.some((step) => step.uses === './.github/actions/setup-pkg-cache'));
assert.equal(benchmark.jobs['verify-native-intel']['runs-on'], 'macos-15-intel');
assert.deepEqual(asArray(benchmark.jobs['verify-native-intel'].needs), ['build']);
const benchmarkEvidence = findStep(benchmark.jobs.frontend, 'Require successful exact Build', 'macOS benchmark');
assert.equal(benchmarkEvidence.run, 'node scripts/ci/desktop-build-evidence.mjs validated');
assert.equal(benchmarkEvidence.env.BUILD_RUN_ID, '${{ steps.build.outputs.run_id }}');
assert.equal(benchmarkEvidence.env.BUILD_RUN_ATTEMPT, '${{ steps.build.outputs.run_attempt }}');
for (const job of Object.values(benchmark.jobs)) {
  assert.equal(job.permissions, undefined, 'Benchmark jobs inherit read-only permissions');
  assert.equal(job['continue-on-error'], undefined);
  for (const step of job.steps) assert.equal(step['continue-on-error'], undefined);
}
for (const name of ['Warm dependencies with complete signed Intel build', 'Measure complete signed Intel rebuild']) {
  const step = findStep(benchmark.jobs.build, name, 'macOS benchmark');
  const releaseStep = findStep(reusableJobs['build-macos'], 'Build Tauri macOS bundle', 'macOS release');
  assert.equal(step.run, releaseStep.run.replace('${{ matrix.target }}', 'x86_64-apple-darwin'));
  assert.equal(step.if, undefined);
  for (const [key, value] of Object.entries(releaseStep.env).filter(([key]) => key.startsWith('APPLE_')))
    assert.equal(step.env[key], value, `Benchmark must preserve ${key}`);
}
for (const name of ['Notarize macOS DMG', 'Verify macOS signing and notarization']) {
  const step = findStep(benchmark.jobs.build, name, 'macOS benchmark');
  assert.equal(step.if, undefined);
  assert.equal(
    step.run,
    findStep(reusableJobs['build-macos'], name, 'macOS release').run.replaceAll(
      '${{ matrix.target }}',
      'x86_64-apple-darwin',
    ),
  );
}
assert.equal(
  findStep(
    benchmark.jobs['verify-native-intel'],
    'Verify candidate signing and notarization on native Intel',
    'macOS benchmark',
  ).run,
  findStep(benchmark.jobs.build, 'Verify macOS signing and notarization', 'macOS benchmark').run,
);
const taggedDesktopRelease = parseWorkflow('.github/workflows/release.yml');
const taggedReleaseJobs = taggedDesktopRelease.workflow.jobs;
assert.deepEqual(
  taggedReleaseJobs['build-release'].strategy.matrix.include
    .filter((entry) => entry.desktop_target)
    .map((entry) => ({ runner: entry.runner, target: entry.desktop_target }))
    .sort((left, right) => left.target.localeCompare(right.target)),
  [
    { runner: 'macos-15', target: 'aarch64-apple-darwin' },
    { runner: 'macos-15-intel', target: 'x86_64-apple-darwin' },
  ],
  'Tagged desktop releases must build native Apple Silicon and Intel packages on matching runners.',
);
const taggedBuildStep = findStep(taggedReleaseJobs['build-release'], 'Build Tauri App', 'Tagged desktop release job');
for (const [label, job] of [
  ['Windows desktop', reusableJobs['build-windows']],
  ['macOS desktop', reusableJobs['build-macos']],
  ['tagged desktop', taggedReleaseJobs['build-release']],
]) {
  const nativeTests = findStep(job, 'Verify native desktop contracts', label);
  assert.match(nativeTests.run, /cargo test --locked --release/);
  assert.match(nativeTests.run, /-p app -p tauri-plugin-window-state/);
}
assert.equal(taggedBuildStep.env?.TAURI_SIGNING_PRIVATE_KEY, '${{ secrets.TAURI_PRIVATE_KEY }}');
assert.equal(taggedBuildStep.env?.TAURI_SIGNING_PRIVATE_KEY_PASSWORD, '${{ secrets.TAURI_KEY_PASSWORD }}');
assert.equal(
  taggedBuildStep.with?.includeUpdaterJson,
  false,
  'Parallel release jobs must not race to write an incomplete updater manifest.',
);
assert.match(
  String(taggedBuildStep.with?.args),
  /--target \{0\}/,
  'Tagged macOS builds must pass the matrix target through to Tauri.',
);
assert.equal(
  taggedBuildStep.env?.RIVET_DESKTOP_TARGET,
  '${{ matrix.desktop_target }}',
  'Tagged macOS builds must explicitly pass their target to the executor-sidecar build.',
);
assert.equal(
  findActionStep(taggedReleaseJobs['build-release'], 'Swatinem/rust-cache@v2', 'Tagged desktop release job').with?.key,
  '${{ matrix.desktop_target || matrix.runner }}',
  'Tagged release builds must keep Rust target caches separate by runner target.',
);
assert.match(
  String(
    findStep(taggedReleaseJobs['build-release'], 'Verify packaged macOS sidecars', 'Tagged desktop release job').run,
  ),
  /verify-macos-sidecars\.mjs[\s\S]*matrix\.desktop_target/,
  'Tagged macOS releases must validate the packaged sidecars before upload.',
);
assert.deepEqual(
  asArray(taggedReleaseJobs['publish-updater-manifest'].needs),
  ['build-release'],
  'The updater manifest must be published only after every release architecture uploaded its artifacts.',
);

const npmPublish = parseWorkflow('.github/workflows/publish-npm-packages.yml');
assert.ok(npmPublish.workflow.on.push.paths.length > 0, 'npm publishing must be path-gated.');
assert.equal(
  npmPublish.workflow.concurrency['cancel-in-progress'],
  false,
  'An active npm publication must never be canceled.',
);

// The full verification workflow and publishing action have no standalone gate of their own.
const callerFiles = execFileSync(
  'git',
  [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '-z',
    '--',
    '.github/workflows/*.yml',
    '.github/workflows/*.yaml',
    ':(glob)**/action.yml',
    ':(glob)**/action.yaml',
  ],
  { cwd: rootDir, encoding: 'utf8' },
)
  .split('\0')
  .filter((file) => file && fs.existsSync(path.join(rootDir, file)));
assertSharedCallers(new Map(callerFiles.map((file) => [file, parseWorkflow(file).workflow])));

assertFastReleasePolicy({
  build: build.workflow,
  images: images.workflow,
  verify: studio.workflow,
  work: verificationBody.workflow,
  publishAction,
  publisher: qualificationPublisher,
  source: parseWorkflow('.github/workflows/studio-server-source-contracts.yml').workflow,
});
console.log('GitHub workflow CI policy is valid.');
