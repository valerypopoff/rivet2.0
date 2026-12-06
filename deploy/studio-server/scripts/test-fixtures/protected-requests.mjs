import http2 from 'node:http2';
import https from 'node:https';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
// Substitute the remote HTTP servers only. The provider still issues and collects each transport.
export function serveProtectedRequests(t, payload) {
  t.mock.method(https, 'request', (_url, _options, callback) => {
    const req = new EventEmitter();
    req.reusedSocket = false;
    req.end = (body) => {
      queueMicrotask(async () => {
        const response = Readable.from([Buffer.from(await payload(body))]);
        response.statusCode = 200;
        response.headers = { 'x-rivet-correlation-id': randomUUID() };
        callback(response);
      });
    };
    return req;
  });
  t.mock.method(http2, 'connect', () => {
    const session = new EventEmitter();
    session.socket = { alpnProtocol: 'h2' };
    session.destroy = () => {};
    session.request = () => {
      const stream = new PassThrough(),
        end = stream.end.bind(stream);
      stream.end = (body) => {
        queueMicrotask(async () => {
          stream.emit('response', { ':status': 200, 'x-rivet-correlation-id': randomUUID() });
          end(await payload(body));
        });
      };
      return stream;
    };
    return session;
  });
}
