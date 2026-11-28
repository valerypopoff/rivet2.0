// Keep this bootstrap free of runtime/package imports. In source development
// Node 24 strips these few types itself; tsx and native helpers load only after
// the independent process owner has registered the worker with the OS.
import { serialize, deserialize } from 'node:v8';
import { pathToFileURL } from 'node:url';

const entry = process.argv[2];
const version = Number(process.argv[3]);
const source = process.argv[4] === 'source';
if (!entry || !Number.isSafeInteger(version) || version < 1 || !process.send) process.exit(1);
process.once('disconnect', () => process.exit(1));
let activated = false;
const activate = (raw: unknown) => {
  try {
    if (activated || !Buffer.isBuffer(raw)) throw new Error('Invalid worker activation.');
    const packet = deserialize(raw) as { version?: number; message?: { type?: string } };
    if (packet.version !== version || packet.message?.type !== 'activate')
      throw new Error('Invalid worker activation.');
    activated = true;
    process.off('message', activate);
    void (async () => {
      if (source) (await import('tsx/esm/api')).register();
      await import(pathToFileURL(entry).href);
    })().catch(() => process.exit(1));
  } catch {
    process.exit(1);
  }
};
process.on('message', activate);
process.send(serialize({ version, message: { type: 'bootstrap', nowNs: process.hrtime.bigint() } }), (error) => {
  if (error) process.exit(1);
});
