import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { privateCloudEvidence } from '../lib/private-cloud-evidence.mjs';

/** Local-only provider boundary. The real adapter sends authenticated HTTP and
 * a conditional DELETE; no manually assigned completion flag supplies proof. */
export async function recoveryCloudFixture(ownerBytes, { lostReply = false } = {}) {
  let present = true,
    deletes = 0;
  const server = http.createServer((request, response) => {
    try {
      assert.equal(request.headers.authorization, 'Bearer controller-fixture');
      const url = new URL(request.url, 'http://127.0.0.1');
      assert.equal(url.pathname, '/storage/v1/b/local-controller-proof/o/qualification%2Factive.lock');
      if (request.method === 'DELETE') {
        assert.equal(url.searchParams.get('ifGenerationMatch'), '123');
        assert.ok(present && deletes === 0, 'Original cloud DELETE was replayed');
        deletes++;
        present = false;
        if (lostReply) {
          request.socket.destroy();
          return;
        }
        response.writeHead(204);
        response.end();
        return;
      }
      assert.equal(request.method, 'GET');
      response.writeHead(present ? 200 : 404, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify(
          present
            ? {
                generation: '123',
                size: String(ownerBytes.length),
                md5Hash: createHash('md5').update(ownerBytes).digest('base64'),
              }
            : {},
        ),
      );
    } catch {
      response.writeHead(400);
      response.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    evidence: privateCloudEvidence({
      bucket: 'local-controller-proof',
      prefix: 'qualification',
      origin: `http://127.0.0.1:${server.address().port}`,
      token: async () => 'controller-fixture',
      requestTimeoutMs: 5000,
    }),
    deletes: () => deletes,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
