import assert from 'node:assert/strict';
import { rootStructuralMutation } from './structural-fixture-admission.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { parse, stringify } from 'yaml';
import { HA_ROUTING_PROPAGATION_MS } from './ha-routing-withdrawal.mjs';
import { pollStagingReadiness } from './staging-readiness-poll.mjs';
import { managedGateSignal } from './managed-gate-command.mjs';
import { submitHaBackgroundProbe } from './ha-background-probe.mjs';
import { withHaLatestAdmission } from '../fixtures/ha-latest-controls.mjs';
import {
  createHostedEvaluationSubmission,
  createHostedEvaluationFixtureContents,
} from '../kubernetes-hosted-evaluation-gate.mjs';

export const haRetirementProbeDelayMs = HA_ROUTING_PROPAGATION_MS + 45_000;
export function haProofTimeoutMs({ deploymentTimeoutSeconds = 600 }) {
  assert.ok(
    Number.isSafeInteger(deploymentTimeoutSeconds) &&
      deploymentTimeoutSeconds > 0 &&
      Number.isSafeInteger(deploymentTimeoutSeconds * 1000),
    'HA proof requires a positive whole-second deployment timeout',
  );
  return deploymentTimeoutSeconds * 1000;
}
function until(description, check, timeoutMs = 180_000) {
  return pollStagingReadiness(check, {
    timeoutMs,
    intervalMs: 500,
    timeoutMessage: `HA proof timed out: ${description}`,
    signal: managedGateSignal(),
  });
}

/** Disposable fixture observations, not production retirement policy. Every
 * receipt is tied to an actual accepted operation and the retiring pod UID. */
export class HaReleaseProbes {
  constructor(gate, baseUrl, rootDir, { editorHoldMs = 25_000 } = {}) {
    assert.ok(Number.isSafeInteger(editorHoldMs) && editorHoldMs >= 25_000 && editorHoldMs <= 45_000);
    this.gate = gate;
    this.baseUrl = baseUrl;
    this.rootDir = rootDir;
    this.editors = [];
    this.notifications = [];
    this.evaluations = [];
    this.background = [];
    this.withdrawn = [];
    this.editorHoldMs = editorHoldMs;
  }
  request(route, options) {
    return this.gate.requestWorkflow(this.baseUrl, route, options);
  }
  kube(args, extra = {}) {
    return this.gate.kubectl(['-n', this.gate.config.namespace, ...args], { capture: true, ...extra });
  }
  prepareLatestProbe() {
    return (this.latestFixturePromise ??= (async () => {
      const template =
        this.template ??
        (await fs.readFile(
          path.join(this.rootDir, 'deploy/studio-server/scripts/fixtures/managed-release-gate.rivet-project'),
          'utf8',
        ));
      const project = parse(template);
      project.data.metadata.id = randomUUID();
      project.data.metadata.title = `HA latest controls ${project.data.metadata.id}`;
      delete project.data.uiGraphs;
      withHaLatestAdmission(project.data.graphs[project.data.metadata.mainGraphId].nodes);
      const upload = await this.request('/api/workflows/projects/upload', {
        method: 'POST',
        headers: { 'X-Rivet-Namespace-Intent': '1' },
        body: JSON.stringify({
          folderRelativePath: '',
          mutation: rootStructuralMutation(),
          fileName: `ha-latest-${project.data.metadata.id}.rivet-project`,
          contents: stringify(project),
        }),
      });
      const relativePath = upload.project.relativePath;
      const snapshot = await this.request(
        `/api/workflows/projects/web-apps?relativePath=${encodeURIComponent(relativePath)}`,
      );
      const endpoint = `ha-latest-${upload.project.id}`;
      await this.request('/api/workflows/projects/publish', {
        method: 'POST',
        body: JSON.stringify({
          relativePath,
          settings: { endpointName: endpoint },
          preconditions: {
            expectedProjectId: snapshot.projectId,
            expectedDraftRevisionId: snapshot.draftRevisionId,
            expectedPublicationVersion: snapshot.publicationVersion,
          },
        }),
      });
      this.latestEndpoint = endpoint;
      return endpoint;
    })());
  }
  async sql(query) {
    if (this.gate.readProofSql) return this.gate.readProofSql(query);
    const result = await this.kube([
      'exec',
      'deployment/release-gate-postgres',
      '--',
      'psql',
      '-U',
      'rivet',
      '-d',
      'rivet',
      '-At',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      query,
    ]);
    return JSON.parse(result.stdout.trim());
  }
  async prepare({ embeddedMaintenance = false, retirementDelayMs = haRetirementProbeDelayMs } = {}) {
    assert.ok(Number.isSafeInteger(retirementDelayMs) && retirementDelayMs >= haRetirementProbeDelayMs);
    this.retirementDelayMs = retirementDelayMs;
    const state = JSON.parse(
      await fs.readFile(path.join(this.gate.config.artifactsDir, 'ha-persisted-state.json'), 'utf8'),
    );
    const template = await this.request('/api/workflows/projects/download', {
      method: 'POST',
      body: JSON.stringify({ relativePath: state.relativePath, version: 'live' }),
    });
    this.template = template;
    this.projectPath = state.relativePath;
    this.projectId = parse(template).data.metadata.id;
    const project = parse(template);
    project.data.metadata.id = randomUUID();
    this.backgroundEndpoint = `ha-background-${project.data.metadata.id}`;
    delete project.data.uiGraphs;
    const graph = project.data.graphs[project.data.metadata.mainGraphId];
    graph.nodes = {
      '[input]:graphInput "Input"': {
        data: { id: 'input', dataType: 'string' },
        outgoingConnections: ['data->"Output" output/value', 'data->"Background" background/input1'],
        visualData: '0/0/300/null//',
      },
      '[output]:graphOutput "Output"': { data: { id: 'output', dataType: 'string' }, visualData: '700/0/300/null//' },
      '[background]:startBackgroundBranch "Background"': {
        data: {},
        outgoingConnections: ['output1->"Tail" tail/input1'],
        visualData: '200/0/300/null//',
      },
      '[tail]:delay "Tail"': {
        data: { delay: retirementDelayMs, useDelayInput: false },
        visualData: '400/0/300/null//',
      },
    };
    const upload = await this.request('/api/workflows/projects/upload', {
      method: 'POST',
      headers: { 'X-Rivet-Namespace-Intent': '1' },
      body: JSON.stringify({
        folderRelativePath: '',
        mutation: rootStructuralMutation(),
        fileName: 'ha-background.rivet-project',
        contents: stringify(project),
      }),
    });
    const relativePath = upload.project.relativePath;
    this.backgroundWorkflowId = upload.project.id;
    assert.ok(this.backgroundWorkflowId, 'background fixture must retain its stored workflow identity');
    const snapshot = await this.request(
      `/api/workflows/projects/web-apps?relativePath=${encodeURIComponent(relativePath)}`,
    );
    await this.request('/api/workflows/projects/publish', {
      method: 'POST',
      body: JSON.stringify({
        relativePath,
        settings: { endpointName: this.backgroundEndpoint },
        preconditions: {
          expectedProjectId: snapshot.projectId,
          expectedDraftRevisionId: snapshot.draftRevisionId,
          expectedPublicationVersion: snapshot.publicationVersion,
        },
      }),
    });
    const bundle = await this.request('/api/workflows/project-bundles', {
      method: 'POST',
      body: JSON.stringify({ relativePath: state.relativePath, version: 'published', requestId: randomUUID() }),
    });
    this.bundle = await until('immutable shared export', async () => {
      const status = await this.request(`/api/workflows/project-bundles/${bundle.id}`);
      if (status.phase === 'failed') throw Error(`Bundle preparation failed: ${status.message}`);
      return status.phase === 'ready' ? status : null;
    });
    const pods = JSON.parse(
      (await this.kube(['get', 'pods', '-l', `app.kubernetes.io/instance=${this.gate.config.release}`, '-o', 'json']))
        .stdout,
    ).items;
    const restoreOwners = pods.filter((p) => p.spec.volumes?.some((v) => v.persistentVolumeClaim));
    assert.equal(restoreOwners.length, 1, 'only the maintenance owner may mount restore data');
    if (embeddedMaintenance) {
      const owner = restoreOwners[0];
      assert.equal(owner.metadata.labels['app.kubernetes.io/component'], 'backend');
      assert.ok(
        owner.spec.containers
          .find((c) => c.name === 'backend')
          .env.some(
            (e) =>
              e.name === 'RIVET_HA_CONTROL_PLANE_MODE' &&
              e.value === (embeddedMaintenance === 'singleton' ? 'singleton' : 'singleton-overlap'),
          ),
      );
      if (embeddedMaintenance === 'singleton') return;
      const observed = JSON.parse(
        (await this.kube(['exec', owner.metadata.name, '-c', 'backend', '--', 'node', '/opt/rivet/retire-backend.mjs']))
          .stdout,
      );
      assert.equal(observed.housekeeping?.state, 'owner');
      assert.equal(observed.housekeeping.podUid, owner.metadata.uid);
    } else assert.match(restoreOwners[0].metadata.name, /-maintenance-backend-0$/);
  }
  async beforeRetirement(pod, originalPods) {
    // Full-release evidence covers the original owners. Temporary surge Pods
    // still use normal retirement/draining, without adding another fixture run.
    if (originalPods && !originalPods.some((p) => p.metadata.name === pod.name && p.metadata.uid === pod.uid)) return;
    const match = /-ha-backend-([01])$/.exec(pod.name);
    if (match) {
      const neighbor = pod.name.slice(0, -1) + (match[1] === '0' ? '1' : '0');
      const source = await fs.readFile(
        path.join(this.rootDir, 'deploy/studio-server/scripts/fixtures/ha-notification-probe.mjs'),
        'utf8',
      );
      const result = await this.kube(
        ['exec', '-i', pod.name, '-c', pod.container, '--', 'node', '--input-type=module', '-', neighbor],
        { input: source },
      );
      this.notifications.push({ pod: pod.name, uid: pod.uid, receipt: JSON.parse(result.stdout.trim()) });
      await this.startEditor(pod, pod.name.slice(0, -1) + (match[1] === '0' ? '1' : '0'), this.editorHoldMs);
      const runId = `ha-${randomUUID()}`;
      const submission = createHostedEvaluationSubmission({ runId, label: runId });
      submission.projectContents = createHostedEvaluationFixtureContents(this.template, {
        trialDelayMs: haRetirementProbeDelayMs,
      });
      submission.projectPath = this.projectPath;
      submission.dataset.projectId = this.projectId;
      submission.dataset.cases = Array.from({ length: 6 }, (_, index) => ({
        id: `case-${index}`,
        name: `Case ${index}`,
        values: { input: 'ha-preserved' },
      }));
      await this.request('/api/workflows/evaluation-runs/hosted', { method: 'POST', body: JSON.stringify(submission) });
      const jobs = await until('Evaluation accepted on retiring owner', async () => {
        const rows = await this.sql(
          `SELECT COALESCE(json_agg(json_build_object('jobId',job_id,'attempt',attempt,'worker',worker_id)), '[]') FROM evaluation_hosted_trial_jobs WHERE run_id='${runId}' AND status='accepted' AND worker_id LIKE 'evaluation-worker:${pod.name}:%'`,
        );
        return rows.length ? rows : null;
      });
      this.evaluations.push({ pod: pod.name, uid: pod.uid, runId, jobs });
    }
    if (/-ha-execution(?:-next)?-\d+$/.test(pod.name)) {
      const source = `const response=await (${submitHaBackgroundProbe.toString()})('http://127.0.0.1:'+process.env.PORT+'/workflows/${this.backgroundEndpoint}',process.env.RIVET_KEY);console.log(JSON.stringify(response));`;
      const response = JSON.parse(
        (await this.kube(['exec', pod.name, '-c', pod.container, '--', 'node', '--input-type=module', '-e', source]))
          .stdout,
      );
      assert.equal(response.status, 200);
      assert.equal(response.body.output.value, JSON.stringify({ input: 'preserved' }));
      assert.ok(response.correlationId);
      this.background.push({
        ...(this.retirementDelayMs !== haRetirementProbeDelayMs ? { retirementDelayMs: this.retirementDelayMs } : {}),
        pod: pod.name,
        uid: pod.uid,
        acceptedAt: new Date().toISOString(),
        workflowId: this.backgroundWorkflowId,
        correlationId: response.correlationId,
      });
    }
  }
  async startEditor(pod, neighbor, holdMs = 25_000) {
    if (!this.overlapBundle) await this.prepareLatestProbe();
    const marker = `/tmp/rivet-ha-probe-${randomUUID()}.json`;
    const source = await fs.readFile(
      path.join(this.rootDir, 'deploy/studio-server/scripts/fixtures/ha-editor-retirement-probe.mjs'),
      'utf8',
    );
    const controls = await fs.readFile(
      path.join(this.rootDir, 'deploy/studio-server/scripts/fixtures/ha-latest-controls.mjs'),
    );
    const probe = { pod: pod.name, uid: pod.uid, receipt: null, error: null };
    this.editors.push(probe);
    probe.completed = this.kube(
      [
        'exec',
        '-i',
        pod.name,
        '-c',
        pod.container,
        '--',
        'node',
        '--input-type=module',
        '-',
        marker,
        neighbor,
        String(holdMs),
        JSON.stringify(this.overlapBundle ?? { endpoint: this.latestEndpoint }),
        `data:text/javascript;base64,${controls.toString('base64')}`,
      ],
      { input: source },
    ).then(
      (result) => {
        probe.receipt = JSON.parse(result.stdout.trim().split('\n').at(-1));
      },
      (error) => {
        probe.error = error;
      },
    );
    await until(
      'accepted paused editor run',
      async () => {
        if (probe.error) throw probe.error;
        const result = await this.kube([
          'exec',
          pod.name,
          '-c',
          pod.container,
          '--',
          'node',
          '-e',
          'process.stdout.write(require("node:fs").existsSync(process.argv[1])?require("node:fs").readFileSync(process.argv[1],"utf8"):"null")',
          marker,
        ]);
        return JSON.parse(result.stdout)?.phase === 'paused';
      },
      90_000,
    );
  }
  async afterWithdrawal(pod) {
    this.withdrawn.push({ pod: pod.name, uid: pod.uid });
    const evaluation = this.evaluations.find((p) => p.uid === pod.uid);
    if (evaluation) {
      const jobs = await this.sql(
        `SELECT json_agg(json_build_object('jobId',job_id,'attempt',attempt,'worker',worker_id,'status',status,'executionStatus',trial_json->>'executionStatus')) FROM evaluation_hosted_trial_jobs WHERE run_id='${evaluation.runId}'`,
      );
      for (const accepted of evaluation.jobs) {
        const completed = jobs.find((j) => j.jobId === accepted.jobId);
        assert.equal(completed.status, 'settled');
        assert.equal(completed.executionStatus, 'completed');
        assert.equal(completed.attempt, 1);
        assert.equal(completed.worker, accepted.worker);
      }
      evaluation.preserved = true;
    }
    const background = this.background.find((p) => p.uid === pod.uid);
    if (background) {
      assert.ok(background.workflowId, 'background proof must be bound to its stored workflow');
      // Global traffic keeps creating newer recordings while this delayed
      // background run settles. Its absence from the latest global page does
      // not mean it was lost. This fixture has at most fifty retirement runs;
      // require a complete project-scoped page rather than relaxing durability.
      const page = await this.request(
        `/api/workflows/recordings/workflows/${encodeURIComponent(background.workflowId)}/runs?page=1&pageSize=100&status=all`,
      );
      background.recordingLookup = { workflowId: page.workflowId, totalRuns: page.totalRuns, hasMore: page.hasMore };
      assert.equal(page.workflowId, background.workflowId, 'Wrong background recording catalog');
      assert.equal(page.hasMore, false, 'background fixture recording catalog must be complete');
      const recordings = page.runs.filter(
        (r) =>
          r.workflowId === background.workflowId &&
          r.executionIdentity?.surface === 'workflow_endpoint' &&
          r.executionIdentity.correlationId === background.correlationId,
      );
      background.recordingLookup.matches = recordings.map(({ id, status }) => ({ id, status }));
      assert.equal(recordings.length, 1, 'one full-run recording must be durable before removing its owner');
      assert.equal(recordings[0].status, 'succeeded');
      assert.ok(typeof recordings[0].id === 'string' && recordings[0].id, 'Missing durable recording ID');
      background.recordingId = recordings[0].id;
      background.completedAt = new Date().toISOString();
    }
    if (/-maintenance-backend-0$/.test(pod.name)) {
      const response = await fetch(`${this.baseUrl}/api/workflows/project-bundles/${this.bundle.id}/download`, {
        headers: this.gate.probeHeaders,
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
      });
      assert.equal(response.status, 200);
      const digest = createHash('sha256')
        .update(Buffer.from(await response.arrayBuffer()))
        .digest('hex');
      assert.equal(digest, this.bundle.archiveHash);
      this.bundleVerified = true;
    }
  }
  async finish() {
    await Promise.all(this.editors.map((p) => p.completed));
    for (const p of this.editors) if (p.error) throw p.error;
    assert.equal(this.editors.length, 2);
    assert.equal(this.notifications.length, 2);
    assert.ok(this.editors.every((p) => p.receipt?.phase === 'passed'));
    assert.equal(this.evaluations.length, 2);
    assert.ok(this.evaluations.every((p) => p.preserved));
    assert.equal(this.background.length, 2);
    assert.ok(this.background.every((p) => p.recordingId));
    assert.equal(this.bundleVerified, true);
    const source = await fs.readFile(
      path.join(this.rootDir, 'deploy/studio-server/scripts/fixtures/ha-notification-probe.mjs'),
      'utf8',
    );
    const left = `${this.gate.config.release}-ha-backend-0`,
      right = `${this.gate.config.release}-ha-backend-1`;
    const result = await this.kube(
      ['exec', '-i', left, '-c', 'backend', '--', 'node', '--input-type=module', '-', right, 'folders'],
      { input: source },
    );
    this.folderNotifications = JSON.parse(result.stdout.trim());
    const report = this.snapshot();
    await this.gate.artifact('ha-workload-probes.json', JSON.stringify(report, null, 2));
    return report;
  }
  snapshot() {
    return {
      editors: this.editors.map(({ completed, error, ...p }) => ({ ...p, ...(error ? { error: String(error) } : {}) })),
      evaluations: this.evaluations,
      notifications: this.notifications,
      folderNotifications: this.folderNotifications,
      background: this.background,
      bundle: this.bundle,
      withdrawn: this.withdrawn,
      bundleVerified: this.bundleVerified === true,
    };
  }
}
