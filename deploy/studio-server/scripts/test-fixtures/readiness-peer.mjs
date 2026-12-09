// @ts-check
import assert from 'node:assert/strict';
import net from 'node:net';

// A protocol peer, not a database substitute for storage acceptance. It makes
// socket failures deterministic while exercising the installed pg driver.
/**
 * @param {import('../../../../packages/studio-server-api/src/tests/helpers/storage-readiness-contract.js').ReadinessPeerOptions} [options]
 * @returns {Promise<import('../../../../packages/studio-server-api/src/tests/helpers/storage-readiness-contract.js').ReadinessPeer>}
 */
export async function startReadinessPeer({ holdClose = false, holdQuery = false } = {}) {
  /** @type {Set<import('node:net').Socket>} */
  const sockets = new Set();
  /** @type {string[]} */
  const queries = [];
  let connections = 0,
    terminations = 0;
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    connections++;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.on('end', () => {
      if (!holdClose) socket.end();
    });
    let started = false;
    /** @type {Buffer} */
    let pending = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      if (!started) {
        if (pending.length < 4 || pending.length < pending.readInt32BE(0)) return;
        pending = pending.subarray(pending.readInt32BE(0));
        started = true;
        socket.write(Buffer.from([82, 0, 0, 0, 8, 0, 0, 0, 0, 90, 0, 0, 0, 5, 73]));
      }
      while (pending.length >= 5) {
        const length = pending.readInt32BE(1) + 1;
        if (pending.length < length) return;
        if (pending[0] === 81) {
          queries.push(pending.subarray(5, length - 1).toString());
          if (!holdQuery)
            socket.write(
              Buffer.concat([
                Buffer.from([67, 0, 0, 0, 13]),
                Buffer.from('SELECT 1\0'),
                Buffer.from([90, 0, 0, 0, 5, 73]),
              ]),
            );
        } else if (pending[0] === 88) {
          terminations++;
          if (!holdClose) socket.end();
        }
        pending = pending.subarray(length);
      }
    });
  });
  /** @type {Promise<void>} */
  const listening = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  await listening;
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    databaseUrl: `postgres://postgres@127.0.0.1:${address.port}/fixture`,
    queries,
    sockets,
    get connections() {
      return connections;
    },
    get terminations() {
      return terminations;
    },
    disconnect() {
      for (const socket of sockets) socket.destroy();
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      /** @type {Promise<void>} */
      const closed = new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      await closed;
    },
  };
}
