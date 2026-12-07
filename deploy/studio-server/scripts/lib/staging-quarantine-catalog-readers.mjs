import assert from 'node:assert/strict';
import { open } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { stagingHostname } from './reusable-staging-state.mjs';
import { catalogSql } from './staging-quarantine-catalog.mjs';

const enc = encodeURIComponent;
const only = (array) => {
  assert.ok(Array.isArray(array) && array.length === 1);
  return array[0];
};
const dns = (name) => {
  assert.match(name, /^[a-z0-9](?:[-.a-z0-9]*[a-z0-9])?$/);
  return name;
};

// The only object-store operation is a single non-paginated ListObjectsV2.
// No credential leaves the backend. Use the pinned local MinIO Pod, never a cloud endpoint.
const listExportKeys = async () => {
  const { S3Client, ListObjectsV2Command } = require('@aws-sdk/client-s3');
  const e = process.env,
    [ip, installation] = process.argv.slice(1);
  if (
    e.RIVET_LEGACY_RESTORE_INSTALLATION !== installation ||
    e.RIVET_DEPLOYMENT_STORAGE_ENDPOINT !== 'http://release-gate-minio:9000' ||
    e.RIVET_DEPLOYMENT_STORAGE_BUCKET !== 'rivet-release-gate'
  )
    throw Error('Unexpected storage configuration');
  const prefix = (e.RIVET_DEPLOYMENT_STORAGE_PREFIX || 'workflows/') + 'ha-exports/';
  const s3 = new S3Client({
    endpoint: 'http://' + ip + ':9000',
    forcePathStyle: true,
    region: e.RIVET_DEPLOYMENT_STORAGE_REGION,
    maxAttempts: 1,
    credentials: {
      accessKeyId: e.RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY_ID,
      secretAccessKey: e.RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY,
    },
  });
  try {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: 'rivet-release-gate', Prefix: prefix, MaxKeys: 513 }), {
      abortSignal: AbortSignal.timeout(5000),
    });
    const objects = r.Contents ?? [];
    if (
      r.IsTruncated !== false ||
      r.NextContinuationToken ||
      objects.length > 512 ||
      r.KeyCount !== objects.length ||
      !objects.every((o) => o.Key.startsWith(prefix))
    )
      throw Error('Incomplete export listing');
    console.log(JSON.stringify(objects.map((o) => o.Key.slice(prefix.length))));
  } finally {
    s3.destroy();
  }
};

// No arbitrary SQL, paths, workloads, executables, or remote URLs from the CLI.
export function liveCatalogReaders({
  inspection,
  release,
  get,
  api,
  remaining,
  settings,
  operation,
  sessionPath,
  fetchImpl = fetch,
}) {
  const ns = dns(inspection.namespace);
  const v1 = '/api/v1/namespaces/' + ns,
    apps = '/apis/apps/v1/namespaces/' + ns;
  const original = (kind, name) =>
    only(inspection.recovery.resources.filter((r) => r.kind === kind && r.name === name));
  const alive = (x, kind, fromTypedList = false) => {
    // The verified list envelope supplies the type when item TypeMeta is omitted.
    // Individually fetched objects must still carry their expected kind.
    assert.ok(
      (x?.kind === kind || (fromTypedList && x?.kind === undefined)) &&
        x?.metadata?.namespace === ns &&
        x.metadata.uid &&
        !x.metadata.deletionTimestamp,
    );
    return x;
  };
  const workload = async (name, container, image) => {
    const store = container !== 'backend',
      kind = store ? 'Deployment' : 'StatefulSet';
    const controller = alive(await get(apps + '/' + (store ? 'deployments' : 'statefulsets') + '/' + name), kind);
    assert.equal(controller.metadata.uid, original(kind, name).uid);
    const labels = controller.spec.selector.matchLabels;
    const labelSelector = Object.entries(labels)
      .map(([k, v]) => k + '=' + v)
      .join(',');
    assert.ok(labelSelector);
    const list = await get(v1 + '/pods?limit=2&labelSelector=' + enc(labelSelector));
    assert.ok(list?.kind === 'PodList' && !list.metadata?.continue);
    const pod = alive(only(list.items), 'Pod', true);
    const ref = only(pod.metadata.ownerReferences.filter((r) => r.controller));
    const verifyRef = (r, target) =>
      assert.deepEqual([r.kind, r.name, r.uid], [target.kind, target.metadata.name, target.metadata.uid]);
    if (store) {
      const rs = alive(await get(apps + '/replicasets/' + dns(ref.name)), 'ReplicaSet');
      verifyRef(ref, rs);
      verifyRef(only(rs.metadata.ownerReferences.filter((r) => r.controller)), controller);
    } else verifyRef(ref, controller);
    const c = only(pod.spec.containers.filter((c) => c.name === container));
    assert.match(c.image, /@sha256:[a-f0-9]{64}$/);
    if (image) assert.equal(c.image, image);
    const status = only(pod.status.containerStatuses.filter((s) => s.name === container));
    assert.ok(pod.status.phase === 'Running' && status.state.running && status.containerID && status.imageID);
    const identity = {
      name: dns(pod.metadata.name),
      uid: pod.metadata.uid,
      containerID: status.containerID,
      imageID: status.imageID,
    };
    if (store) {
      const mount = only(
        c.volumeMounts.filter((m) => m.mountPath === (container === 'postgres' ? '/var/lib/postgresql/data' : '/data')),
      );
      assert.equal(only(pod.spec.volumes.filter((v) => v.name === mount.name)).persistentVolumeClaim.claimName, name);
      const claim = alive(await get(v1 + '/persistentvolumeclaims/' + name), 'PersistentVolumeClaim');
      const observed = original('PersistentVolumeClaim', name);
      assert.ok(claim.status.phase === 'Bound' && observed.volumeName);
      assert.deepEqual([claim.metadata.uid, claim.spec.volumeName], [observed.uid, observed.volumeName]);
      Object.assign(identity, { claimUid: observed.uid, volume: observed.volumeName });
    }
    if (container === 'minio') {
      assert.ok(isIPv4(pod.status.podIP));
      identity.ip = pod.status.podIP;
    }
    return identity;
  };
  const hostname = stagingHostname(settings, operation);
  const owner = async () => {
    const [postgres, minio, backend, n, routes] = await Promise.all([
      workload('release-gate-postgres', 'postgres', settings.postgresImage),
      workload('release-gate-minio', 'minio', settings.objectStorageImage),
      workload(dns(release) + '-ha-backend', 'backend'),
      get(v1),
      get('/apis/gateway.networking.k8s.io/v1/namespaces/' + ns + '/httproutes?limit=128'),
    ]);
    assert.equal(n?.metadata.uid, inspection.namespaceUid);
    assert.ok(!n.metadata.deletionTimestamp);
    assert.ok(routes?.kind === 'HTTPRouteList' && !routes.metadata?.continue);
    const route = alive(only(routes.items.filter((r) => r.spec.hostnames?.includes(hostname))), 'HTTPRoute', true);
    assert.equal(route.metadata.uid, original('HTTPRoute', route.metadata.name).uid);
    const parent = only(route.spec.parentRefs);
    assert.ok(parent.name === settings.gatewayName && (parent.namespace ?? ns) === settings.gatewayNamespace);
    assert.ok(
      route.spec.rules.length &&
        route.spec.rules.every(
          (r) =>
            !r.filters?.length &&
            r.backendRefs?.length &&
            r.backendRefs.every(
              (b) =>
                b.name === release + '-proxy' &&
                (b.kind ?? 'Service') === 'Service' &&
                !(b.group ?? '') &&
                (b.namespace ?? ns) === ns &&
                !b.filters?.length,
            ),
        ),
    );
    return {
      postgres,
      minio,
      backend,
      routeUid: route.metadata.uid,
      routeVersion: route.metadata.resourceVersion,
      installation: ns + '/' + release,
    };
  };
  const execJson = async (pod, container, cmd) =>
    JSON.parse(
      await api
        .withTimeout(remaining())
        .exec(v1 + '/pods/' + dns(pod.name) + '/exec', cmd, { container, maxOutputBytes: 256 * 1024 }),
    );
  return {
    owner,
    database: (o) =>
      execJson(o.postgres, 'postgres', [
        'psql',
        '-X',
        '-w',
        '-qAt',
        '-v',
        'ON_ERROR_STOP=1',
        '-h',
        '/var/run/postgresql',
        '-U',
        'rivet',
        '-d',
        'rivet',
        '-c',
        catalogSql,
      ]),
    exports: (o) =>
      execJson(o.backend, 'backend', [
        'node',
        '--input-type=commonjs',
        '-e',
        '(' + listExportKeys.toString() + ')().catch(()=>process.exitCode=1)',
        o.minio.ip,
        o.installation,
      ]),
    tree: async () => {
      const file = await open(sessionPath, 'r');
      let session;
      try {
        const b = Buffer.alloc(8193);
        const info = await file.stat();
        assert.ok(info.isFile() && info.size > 0 && info.size < b.length);
        const { bytesRead } = await file.read(b, 0, b.length, 0);
        assert.equal(bytesRead, info.size);
        session = JSON.parse(b.toString('utf8', 0, bytesRead));
      } finally {
        await file.close();
      }
      assert.equal(session.origin, 'https://' + hostname);
      assert.match(session.cookie, /^rivet_ui_token=[A-Za-z0-9._~+/=%-]+$/);
      const headers = { cookie: session.cookie };
      if (session.bearer) {
        assert.match(session.bearer, /^[!-~]+$/);
        headers.authorization = 'Bearer ' + session.bearer;
      }
      const r = await fetchImpl(session.origin + '/api/workflows/tree', {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(remaining()),
      });
      try {
        assert.ok(
          r.status === 200 && /^application\/json\b/i.test(r.headers.get('content-type')) && !r.headers.has('link'),
        );
        const chunks = [];
        let size = 0;
        for await (const b of r.body) {
          size += b.length;
          assert.ok(size <= 1024 * 1024);
          chunks.push(b);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } finally {
        await r.body?.cancel().catch(() => {});
      }
    },
  };
}
