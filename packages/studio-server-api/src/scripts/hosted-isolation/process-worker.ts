import { runPrototypeRoot } from './runtime.js';
import { prototypeFailure, type PrototypeDefinition } from './protocol.js';
import type { ProcessReply, ProcessRequest } from './process-pool.js';

if (!process.send) throw new Error('Process prototype requires its owned IPC channel.');
let definition: PrototypeDefinition | undefined;
let active: { id: number; release(): void } | undefined;
const send = (message: ProcessReply) => {
  if (!process.connected) return;
  process.send!(message, (error: Error | null) => {
    if (error) process.exit(1);
  });
};
process.once('disconnect', () => process.exit(1));
process.on('message', (message: ProcessRequest) => {
  if (!message || typeof message !== 'object') return;
  if (message.kind === 'initialize') {
    if (definition) return process.exit(1);
    definition = message.definition;
    send({ kind: 'ready' });
    return;
  }
  if (message.kind === 'shutdown') {
    process.exit(active ? 1 : 0);
    return;
  }
  if (message.kind === 'release') {
    if (active?.id === message.id) active.release();
    return;
  }
  if (message.kind !== 'run' || !definition || active) return process.exit(1);
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  active = { id: message.id, release };
  const request = message.hold
    ? {
        ...message.request,
        context: {
          ...message.request.context,
          __processHold: {
            type: 'any' as const,
            value: async () => {
              send({ kind: 'holding', id: message.id });
              await hold;
            },
          },
        },
      }
    : message.request;
  void runPrototypeRoot(definition, request, new AbortController().signal, (event) =>
    send({ kind: 'event', id: message.id, event }),
  ).then(
    (result) => {
      active = undefined;
      send({ kind: 'settled', id: message.id, result });
    },
    (error) => {
      send({ kind: 'fatal', id: message.id, error: prototypeFailure(error) });
    },
  );
});
