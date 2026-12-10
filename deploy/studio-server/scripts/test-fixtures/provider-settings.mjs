import assert from 'node:assert/strict';

// Local settings transport and process inventory; the qualification implementation stays real.
export function qualificationSettingsFixture(t, { correct = false, byteLimit = '0', failPatch } = {}) {
  const baseUrl = 'https://settings.invalid';
  const values = {
    '/api/app-settings/run-recordings': {
      retentionDays: correct ? 0 : 14,
      maxRunsPerEndpoint: correct ? 0 : 100,
      maxPendingWrites: 100,
    },
    '/api/app-settings/runtime-limits': { proxyReadTimeoutSeconds: correct ? 3600 : 180, commandTimeoutSeconds: 30 },
  };
  const patches = [],
    reads = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    options.signal.throwIfAborted();
    const target = new URL(url);
    assert.equal(target.origin, baseUrl, 'Unexpected settings origin');
    const route = target.pathname;
    assert.ok(Object.hasOwn(values, route));
    assert.equal(options.method, undefined, 'Settings observation is GET-only');
    reads.push(route);
    return new Response(JSON.stringify(values[route]), { headers: { etag: '"settings-revision"' } });
  });
  const pods = ['backend', 'execution', 'proxy'].map((role) => ({
    metadata: { name: role, uid: role + '-uid', labels: { 'app.kubernetes.io/component': role } },
    status: {
      containerStatuses: [
        { name: role === 'execution' ? 'api' : role, containerID: role + '-process', state: { running: {} } },
      ],
    },
  }));
  const gate = {
    operation: { requestContinuityProfile: {}, installed: { qualificationValues: {}, baseline: { proxy: 1 } } },
    config: { baseUrl },
    probeHeaders: {},
    assertProofContext: async () => {},
    pods: async () => structuredClone(pods),
    kube: async (args) => {
      const pod = pods.find((item) => item.metadata.name === args[1]);
      assert.ok(pod, 'Unknown settings process');
      const role = pod.metadata.labels['app.kubernetes.io/component'];
      const container = role === 'execution' ? 'api' : role;
      const command =
        role === 'proxy'
          ? ['cat', '/tmp/nginx/rivet-proxy-timeout.inc']
          : ['node', '-e', "process.stdout.write(JSON.stringify(process.env.RIVET_RECORDINGS_MAX_TOTAL_BYTES ?? '0'))"];
      assert.deepEqual(args, ['exec', pod.metadata.name, '-c', container, '--', ...command]);
      return { stdout: role === 'proxy' ? 'proxy_read_timeout 3600s;' : JSON.stringify(byteLimit) };
    },
    requestWorkflow: async (_base, route, options) => {
      assert.equal(_base, baseUrl);
      assert.ok(Object.hasOwn(values, route), 'Unknown settings route');
      assert.equal(options.method, 'PATCH');
      assert.equal(options.headers['If-Match'], '"settings-revision"');
      patches.push({ route, body: JSON.parse(options.body) });
      if (failPatch) throw Error(failPatch);
      Object.assign(values[route], JSON.parse(options.body));
      return {};
    },
  };
  return { gate, values, patches, reads };
}
