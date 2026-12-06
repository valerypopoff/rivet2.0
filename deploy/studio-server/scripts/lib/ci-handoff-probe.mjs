import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { parse, stringify } from 'yaml';
import { createContinuityAdmissionCode } from '../qualification/provider-request-continuity.mjs';
import { collectContinuityResponse } from './continuity-http-transport.mjs';
import { rootStructuralMutation } from './structural-fixture-admission.mjs';
import { completedRecordings } from '../qualification/fixture-recordings.mjs';
import { managedGateSignal, withManagedGateSignal } from './managed-gate-command.mjs';
import { matchesKubernetesTemplate } from './kubernetes-template-match.mjs';

export function ciProxyRetirement(before, pods, candidateTemplate) {
  const original = before.filter((p) => p.metadata.labels?.['app.kubernetes.io/component'] === 'proxy');
  assert.ok(original.length, 'Original proxy inventory is missing');
  const retiring = original.find((p) =>
    pods.some((n) => n.metadata.uid === p.metadata.uid && n.metadata.deletionTimestamp),
  );
  const replacement = pods.find(
    (p) =>
      p.metadata.labels?.['app.kubernetes.io/component'] === 'proxy' &&
      !original.some((o) => o.metadata.uid === p.metadata.uid) &&
      !p.metadata.deletionTimestamp &&
      p.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True') &&
      matchesKubernetesTemplate(p.spec, candidateTemplate.spec),
  );
  return retiring && replacement
    ? { retiringUid: retiring.metadata.uid, replacementUid: replacement.metadata.uid }
    : null;
}

// A web-only release need not withdraw an unchanged execution Pod. In that
// case keep its caller in flight until the changed workload actually replaced
// its Pods, rather than demanding an execution retirement that cannot happen.
export function ciCompletedUpdate(before, pods, templates) {
  const changed = templates
    .filter((t) => ['Deployment', 'StatefulSet'].includes(t.kind))
    .filter((t) => {
      const role = t.metadata.labels?.['app.kubernetes.io/component'];
      const original = before.filter((p) => p.metadata.labels?.['app.kubernetes.io/component'] === role);
      return original.length && original.some((p) => !matchesKubernetesTemplate(p.spec, t.spec.template.spec));
    });
  if (!changed.length) return null;
  for (const t of changed) {
    const role = t.metadata.labels['app.kubernetes.io/component'];
    const old = before.filter((p) => p.metadata.labels?.['app.kubernetes.io/component'] === role);
    if (old.some((o) => pods.some((p) => p.metadata.uid === o.metadata.uid))) return null;
    if (
      !pods.some(
        (p) =>
          p.metadata.labels?.['app.kubernetes.io/component'] === role &&
          !p.metadata.deletionTimestamp &&
          p.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True') &&
          matchesKubernetesTemplate(p.spec, t.spec.template.spec),
      )
    )
      return null;
  }
  return { changedRoles: [...new Set(changed.map((t) => t.metadata.labels['app.kubernetes.io/component']))].sort() };
}

/** One original caller, held by the existing fixture until an actual old proxy
 * retires. This HTTP-only Kind probe cannot certify GKE HTTP/2 or Gateway. */
export async function startCiHandoffProbe(gate, template, wait) {
  const project = parse(template),
    requestId = randomUUID();
  project.data.metadata.id = randomUUID();
  delete project.data.uiGraphs;
  project.data.graphs[project.data.metadata.mainGraphId].nodes = {
    '[input]:graphInput "Input"': {
      data: { id: 'input', dataType: 'string' },
      outgoingConnections: ['data->"Admission" admission/input'],
      visualData: '0/0/300/null//',
    },
    '[admission]:code "Admission"': {
      data: { inputNames: ['input'], outputNames: ['output', 'delay'], code: createContinuityAdmissionCode(60000) },
      outgoingConnections: ['output->"Delay" delay/input1', 'delay->"Delay" delay/delay'],
      visualData: '200/0/300/null//',
    },
    '[delay]:delay "Delay"': {
      data: { delay: 60000, useDelayInput: true },
      outgoingConnections: ['output1->"Output" output/value'],
      visualData: '400/0/300/null//',
    },
    '[output]:graphOutput "Output"': { data: { id: 'output', dataType: 'string' }, visualData: '600/0/300/null//' },
  };
  const { project: stored } = await gate.requestWorkflow(gate.config.baseUrl, '/api/workflows/projects/upload', {
    method: 'POST',
    headers: { 'X-Rivet-Namespace-Intent': '1' },
    body: JSON.stringify({
      folderRelativePath: '',
      mutation: rootStructuralMutation(),
      fileName: 'ci-handoff.rivet-project',
      contents: stringify(project),
    }),
  });
  const snapshot = await gate.requestWorkflow(
    gate.config.baseUrl,
    `/api/workflows/projects/web-apps?relativePath=${encodeURIComponent(stored.relativePath)}`,
  );
  const endpoint = `ci-handoff-${requestId}`;
  await gate.requestWorkflow(gate.config.baseUrl, '/api/workflows/projects/publish', {
    method: 'POST',
    body: JSON.stringify({
      relativePath: stored.relativePath,
      settings: { endpointName: endpoint },
      preconditions: {
        expectedProjectId: snapshot.projectId,
        expectedDraftRevisionId: snapshot.draftRevisionId,
        expectedPublicationVersion: snapshot.publicationVersion,
      },
    }),
  });
  const body = JSON.stringify({ requestId, delayMs: 60000, waitForProxyRetirement: true, input: 'x'.repeat(16384) });
  const cancellation = new AbortController();
  let releasedAt;
  let responseFailure;
  const response = new Promise((resolve, reject) => {
    const req = http.request(
      `${gate.config.baseUrl}/workflows/${endpoint}`,
      {
        method: 'POST',
        headers: {
          ...gate.probeHeaders,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
          'x-rivet-ha-probe-id': requestId,
        },
        signal: AbortSignal.any(
          [managedGateSignal(), cancellation.signal, AbortSignal.timeout(240000)].filter(Boolean),
        ),
      },
      (res) => collectContinuityResponse(res, res.statusCode, res.headers).then(resolve, reject),
    );
    req.once('error', reject);
    req.end(body);
  }).then((r) => {
    if (!releasedAt)
      throw Object.assign(Error('Original caller completed before old proxy retirement'), {
        haHandoffStatus: r.status,
      });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).output.value, body, 'Full original caller response changed');
    assert.ok(r.headers['x-rivet-correlation-id']);
    return r;
  });
  response.catch((error) => {
    responseFailure = error;
  }); // Failure is joined; it must never trigger execution replay.
  let accepting;
  const observation = new AbortController();
  const observed = withManagedGateSignal(
    AbortSignal.any([managedGateSignal(), observation.signal].filter(Boolean)),
    () =>
      wait('original handoff request acceptance', async () => {
        managedGateSignal()?.throwIfAborted();
        const found = [];
        for (const pod of (await gate.pods()).filter(
          (p) => p.metadata.labels?.['app.kubernetes.io/component'] === 'execution',
        )) {
          const source = `const fs=require('node:fs'),p='/tmp/rivet-continuity-'+process.argv[1]+'.json';console.log(fs.existsSync(p)?fs.readFileSync(p,'utf8'):'null');`;
          const marker = JSON.parse(
            (await gate.kube(['exec', pod.metadata.name, '-c', 'api', '--', 'node', '-e', source, requestId])).stdout,
          );
          if (marker) {
            assert.equal(marker.requestId, requestId);
            assert.equal(marker.podName, pod.metadata.name);
            found.push({ name: pod.metadata.name, uid: pod.metadata.uid, marker });
          }
        }
        assert.ok(found.length <= 1, 'Duplicate accepted request');
        accepting = found[0];
        return accepting;
      }),
  );
  try {
    // The original request may already have failed. Do not hide that response
    // behind a later marker timeout, and never send a replacement execution.
    await Promise.race([observed, response]);
    if (responseFailure) throw responseFailure;
  } catch (error) {
    observation.abort(error);
    cancellation.abort(error);
    await Promise.allSettled([observed, response]);
    throw error;
  } finally {
    observation.abort();
  }
  return {
    acceptingUid: accepting.uid,
    async releaseAfterBoundary(
      before,
      { proxyChanged, withdrawal, retirement, candidateTemplate, completedUpdate, templates } = {},
    ) {
      assert.ok(!releasedAt, 'Do not repeat an uncertain retirement signal');
      const pods = await gate.pods();
      const originalProxies = before.filter((p) => p.metadata.labels?.['app.kubernetes.io/component'] === 'proxy');
      assert.ok(originalProxies.length);
      if (proxyChanged) {
        const observed = ciProxyRetirement(before, pods, candidateTemplate);
        assert.deepEqual(observed, retirement, 'Original proxy retirement is not confirmed');
        assert.ok(observed, 'A candidate proxy must be ready while an original proxy is retiring');
      } else {
        assert.ok(
          originalProxies.every((p) => pods.some((n) => n.metadata.uid === p.metadata.uid)),
          'Unchanged proxies were unexpectedly replaced',
        );
        if (completedUpdate) assert.deepEqual(ciCompletedUpdate(before, pods, templates), completedUpdate);
        else
          assert.ok(
            ['withdrawing', 'draining', 'drained'].includes(withdrawal?.state),
            'Execution routing withdrawal must be acknowledged before releasing the caller',
          );
      }
      assert.ok(pods.some((p) => p.metadata.uid === accepting.uid && p.metadata.name === accepting.name));
      releasedAt = new Date().toISOString();
      await gate.kube([
        'exec',
        accepting.name,
        '-c',
        'api',
        '--',
        'node',
        '-e',
        `require('node:fs').writeFileSync('/tmp/rivet-continuity-'+process.argv[1]+'.retired','',{flag:'wx'})`,
        requestId,
      ]);
      const result = await response;
      let recordings;
      await wait('durable original caller recording', async () => {
        const page = await gate.requestWorkflow(
          gate.config.baseUrl,
          `/api/workflows/recordings/workflows/${stored.id}/runs?page=1&pageSize=100&status=all`,
        );
        recordings = completedRecordings(page, stored.id, new Map([[result.headers['x-rivet-correlation-id'], true]]));
        return recordings;
      });
      return {
        requestId,
        acceptingUid: accepting.uid,
        acceptedAt: accepting.marker.acceptedAt,
        boundary: proxyChanged ? 'proxy-retirement' : completedUpdate ? 'completed-update' : 'execution-withdrawal',
        ...(completedUpdate ? { completedUpdate } : {}),
        ...(proxyChanged ? { retirement } : {}),
        observedAt: releasedAt,
        responseEnded: true,
        responseBytes: result.bytes,
        recordingId: [...recordings.values()][0],
      };
    },
    settle: () => response,
  };
}
