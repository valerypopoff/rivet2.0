import { createServer } from 'node:http';
import { once } from 'node:events';
import { WebSocketServer, type WebSocket } from 'ws';
import { coreCreateProcessor, type GraphOutputs, type GraphProcessor, type Project } from '@valerypopoff/rivet2-core';
import { startDebuggerServer, type DebuggerClientState } from '../../src/debugger';
import { DebuggerSessions } from '../../src/debuggerSessions';

/** Real Server protocol, replay, retirement and graph processing. Only owner
 * discovery and the HTTP catalog are supplied by the browser fixture. */
export async function retainedExecutor() {
  const http = createServer((_req, response) => response.writeHead(501).end());
  const runs: Array<{ owner: string; requestId: string; output?: GraphOutputs }> = [];
  const controls: string[] = [],
    errors: unknown[] = [],
    wire: string[] = [];
  const active = new Set<GraphProcessor>();
  const owners = new Map<string, ReturnType<typeof owner>>();
  function owner(name: string) {
    const sessions = new DebuggerSessions();
    let accepting = true,
      reachable = true;
    const server = new WebSocketServer({
      noServer: true,
      handleProtocols: (_protocols, req) => sessions.selectProtocol(req),
    });
    server.on('connection', (socket) => {
      socket.on('message', (raw) => {
        if (raw.toString().startsWith('{')) wire.push(`${name}:${JSON.parse(raw.toString()).type}`);
      });
    });
    const states = new WeakMap<WebSocket, DebuggerClientState>();
    const clients = new WeakMap<GraphProcessor, WebSocket>();
    const state = (client: WebSocket) => {
      if (!states.has(client)) states.set(client, { uploadedProject: undefined, settings: undefined });
      return states.get(client)!;
    };
    const debuggerServer = startDebuggerServer({
      server,
      sessions,
      allowGraphUpload: true,
      getClientDebuggerState: state,
      getClientsForProcessor: (processor) =>
        clients.has(processor as GraphProcessor) ? [clients.get(processor as GraphProcessor)!] : [],
      getProcessorsForClient: (client, processors) =>
        processors.filter((p) => clients.get(p as GraphProcessor) === client),
      onControl: (_client, raw) => controls.push(JSON.parse(raw).type),
      dynamicGraphRun: async ({ client, graphId, inputs, contextValues, requestId }) => {
        const project = state(client).uploadedProject as Project;
        const run: (typeof runs)[number] = { owner: name, requestId: String(requestId) };
        runs.push(run);
        const created = coreCreateProcessor(project, { graph: graphId, inputs, context: contextValues });
        const release = sessions.retain(client);
        active.add(created.processor);
        clients.set(created.processor, client);
        debuggerServer.attach(created.processor, requestId);
        try {
          run.output = await created.run();
        } catch (error) {
          errors.push(error);
        } finally {
          active.delete(created.processor);
          release();
          created.dispose();
        }
      },
    });
    debuggerServer.on('error', (error) => errors.push(error));
    const result = {
      sessions,
      server,
      accepting: () => accepting,
      reachable: () => reachable,
      retire() {
        accepting = false;
        sessions.beginRetirement();
      },
      disconnect() {
        for (const socket of server.clients) socket.close(1012, 'controlled transport replacement');
      },
      removeAfterSettlement() {
        if (active.size) throw Error('The fixture must settle accepted work before removing its owner');
        reachable = false;
        for (const socket of server.clients) socket.close(1012, 'settled owner removed');
      },
    };
    owners.set(name, result);
    return result;
  }
  const original = owner('original'),
    replacement = owner('replacement');
  http.on('upgrade', (request, socket, head) => {
    const name = new URL(request.url!, 'http://localhost').pathname.split('/').at(-1)!;
    const target = owners.get(name);
    if (!target?.reachable() || !target.sessions.canAccept(request, target.accepting())) {
      socket.destroy();
      return;
    }
    target.server.handleUpgrade(request, socket, head, (client) => target.server.emit('connection', client, request));
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const address = http.address();
  if (!address || typeof address === 'string') throw Error('Missing loopback address');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    original,
    replacement,
    runs,
    controls,
    errors,
    wire,
    async close() {
      await Promise.allSettled([...active].map((p) => p.abort()));
      for (const target of owners.values()) {
        for (const client of target.server.clients) client.terminate();
        await new Promise<void>((resolve) => target.server.close(() => resolve()));
      }
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}
