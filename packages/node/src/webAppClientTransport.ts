import { WebAppClientParentCalls } from './webAppClientParentCalls.js';
import { AbandonedStorageSessions } from './webAppStorageSessions.js';
import {
  parseRivetWebAppServerMessage,
  WEB_APP_PARENT_CAPABILITY,
  WEB_APP_CANCEL_REQUEST_CAPABILITY,
  WEB_APP_PARENT_CALL_BYTES,
  RIVET_WEB_APP_ACTION_PROTOCOL_VERSION,
  RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY,
  decodeRivetWebAppStorageBinaryFrame,
  RIVET_WEB_APP_BROWSER_STORAGE_SAFE_FALLBACK_BYTES,
  type GraphProgress,
  type AgentResponseTrace,
  type RivetWebAppServerMessage,
} from '@valerypopoff/rivet2-core/web-app-runtime';
import type { WebAppClientConfig } from './webAppClientTypes.js';
import { WebAppClientStorageRpc, type HostedBrowserStorageBridge } from './webAppClientStorageRpc.js';

export type { HostedBrowserStorageBridge } from './webAppClientStorageRpc.js';

type WebAppActionResponse = {
  code?: string;
  error?: string;
  statePatch?: Record<string, unknown>;
  storagePatch?: Record<string, unknown>;
  responseTrace?: AgentResponseTrace;
};

export type HostedActionRunner = {
  survivesPageDetach: boolean;
  dispose(): void;
  run(options: {
    componentId: string;
    onProgress(progress: GraphProgress): void;
    revisionKey?: string;
    signal: AbortSignal;
    state: Record<string, unknown>;
    storage?: Record<string, unknown>;
    browserStorage?: HostedBrowserStorageBridge;
  }): Promise<{
    statePatch?: Record<string, unknown>;
    storagePatch?: Record<string, unknown>;
    responseTrace?: AgentResponseTrace;
  }>;
};

export class HostedActionError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly responseTrace?: AgentResponseTrace,
  ) {
    super(message);
  }
}

export function createHostedActionRunner(config: WebAppClientConfig): HostedActionRunner {
  const transport =
    config.actionTransport ??
    (config.actionPath ? { type: 'http' as const, actionPath: config.actionPath } : undefined);
  if (!transport) {
    return {
      survivesPageDetach: false,
      dispose: () => undefined,
      run: async () => {
        throw new Error('Rivet web app action transport is not configured.');
      },
    };
  }
  return transport.type === 'websocket'
    ? createWebSocketActionRunner(transport.socketPath)
    : createHttpActionRunner(transport.actionPath);
}

function checkSnapshotSize(
  snapshot: Record<string, unknown>,
  browserStorage: HostedBrowserStorageBridge | undefined,
  transport: 'http' | 'websocket',
): void {
  const bytes = new TextEncoder().encode(JSON.stringify(snapshot)).byteLength;
  if (bytes <= RIVET_WEB_APP_BROWSER_STORAGE_SAFE_FALLBACK_BYTES) return;
  const message =
    transport === 'http'
      ? 'This Stored Value state is too large for HTTP action transport. Use a current Studio Server WebSocket endpoint with browser-storage RPC v2.'
      : 'This Stored Value state requires browser-storage RPC v2, but the server or proxy did not negotiate it. Update the server before running this action.';
  browserStorage?.reportTransportIncompatibility?.(message);
  throw new HostedActionError(message, 'browser_storage_rpc_required');
}

function createHttpActionRunner(actionPath: string): HostedActionRunner {
  return {
    survivesPageDetach: false,
    dispose: () => undefined,
    async run({ browserStorage, componentId, revisionKey, signal, state, storage }) {
      const snapshot = browserStorage ? await browserStorage.loadSnapshot() : storage ?? {};
      signal.throwIfAborted();
      if (browserStorage) checkSnapshotSize(snapshot, browserStorage, 'http');
      browserStorage?.clearTransportIncompatibility?.();
      const response = await fetch(actionPath, {
        body: JSON.stringify({ componentId, revisionKey, state, storage: snapshot }),
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        method: 'POST',
        signal,
      });
      const result = await readHostedActionResponse(response);
      if (!response.ok) {
        throw new HostedActionError(result.error || 'Action failed.', result.code, result.responseTrace);
      }
      return {
        statePatch: result.statePatch,
        storagePatch: result.storagePatch,
        responseTrace: result.responseTrace,
      };
    },
  };
}

function createWebSocketActionRunner(socketPath: string): HostedActionRunner {
  const embedded = globalThis.window?.parent && window.parent !== window;
  type PendingAction = {
    abortListener: () => void;
    lastSequence: number;
    message: {
      type: 'action.start';
      requestId: string;
      componentId: string;
      revisionKey?: string;
      state: Record<string, unknown>;
    };
    browserStorage?: HostedBrowserStorageBridge;
    legacyStorage?: Record<string, unknown>;
    onProgress(progress: GraphProgress): void;
    reject(error: unknown): void;
    resolve(result: {
      statePatch?: Record<string, unknown>;
      storagePatch?: Record<string, unknown>;
      responseTrace?: AgentResponseTrace;
    }): void;
    runId?: string;
    settled: boolean;
    signal: AbortSignal;
    storageRpc?: WebAppClientStorageRpc;
    parentCalls?: WebAppClientParentCalls;
    startSent: boolean;
  };

  const pendingByRequestId = new Map<string, PendingAction>();
  const pendingByRunId = new Map<string, PendingAction>();
  const storageBySession = new Map<string, WebAppClientStorageRpc>();
  let socket: WebSocket | undefined;
  let ready: Extract<RivetWebAppServerMessage, { type: 'server.ready' }> | undefined;
  const supports = (capability: string) => ready?.capabilities?.includes(capability) === true;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  // Only journal events can resume. Storage and MessagePorts belong to the accepting connection.
  const detachCalls = (pending: PendingAction): void => {
    if (pending.storageRpc?.storageSessionId) storageBySession.delete(pending.storageRpc.storageSessionId);
    pending.storageRpc?.dispose();
    pending.storageRpc = undefined;
    pending.parentCalls?.dispose();
    pending.parentCalls = undefined;
  };
  const settlePending = (pending: PendingAction, settle: () => void): void => {
    if (pending.settled) return;
    pending.settled = true;
    pending.signal.removeEventListener('abort', pending.abortListener);
    detachCalls(pending);
    pendingByRequestId.delete(pending.message.requestId);
    if (pending.runId) pendingByRunId.delete(pending.runId);
    settle();
  };
  const rejectAll = (error: unknown): void => {
    for (const pending of pendingByRequestId.values()) settlePending(pending, () => pending.reject(error));
  };
  const sendRaw = (message: unknown): boolean => {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  };
  const sendBinary = (frame: Uint8Array): boolean => {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(frame);
      return true;
    } catch {
      return false;
    }
  };
  const send = (message: unknown): boolean => !!ready && sendRaw(message);
  const cancelRequest = (pending: PendingAction) => {
    if (pending.startSent && supports(WEB_APP_CANCEL_REQUEST_CAPABILITY))
      send({ type: 'action.cancelRequest', requestId: pending.message.requestId });
  };
  const sendPending = (pending: PendingAction): void => {
    if (!socket || !ready || pending.settled) return;
    if (pending.runId) {
      send({ type: 'run.resume', runId: pending.runId, lastSequence: pending.lastSequence });
      if (pending.signal.aborted) send({ type: 'action.cancel', runId: pending.runId });
    } else if (pending.signal.aborted) {
      // Reconnection must never create a run just to cancel it.
      cancelRequest(pending);
      settlePending(pending, () => pending.reject(pending.signal.reason));
    } else {
      const connection = socket;
      const maxMessageBytes = ready.maxMessageBytes ?? Infinity;
      void (async () => {
        try {
          const useRpc = supports(RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY) && pending.browserStorage != null;
          const storage = useRpc
            ? undefined
            : pending.browserStorage
              ? await pending.browserStorage.loadSnapshot()
              : pending.legacyStorage ?? {};
          if (pending.settled || socket !== connection) return;
          if (pending.signal.aborted) return sendPending(pending);
          if (storage) checkSnapshotSize(storage, pending.browserStorage, 'websocket');
          pending.browserStorage?.clearTransportIncompatibility?.();
          const start = {
            ...pending.message,
            ...(supports(WEB_APP_PARENT_CAPABILITY) && embedded ? { parentCalls: true } : {}),
            ...(useRpc ? { storageRpcVersion: 2 } : { storage: storage ?? {} }),
          };
          const payload = JSON.stringify(start);
          if (new TextEncoder().encode(payload).byteLength > maxMessageBytes)
            throw new HostedActionError(
              'The web app action exceeds the server message limit of ' + maxMessageBytes + ' bytes.',
              'action_too_large',
            );
          if (connection.readyState !== WebSocket.OPEN) return;
          connection.send(payload);
          pending.startSent = true;
        } catch (error) {
          if (socket === connection) settlePending(pending, () => pending.reject(error));
        }
      })();
    }
  };
  const scheduleReconnect = (): void => {
    if (reconnectTimer || disposed) return;
    const delay = Math.min(10_000, 250 * 2 ** reconnectAttempt) + Math.floor(Math.random() * 200);
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(connect, delay);
  };
  const connect = (): void => {
    if (disposed || socket) return;
    // A new action can open the replacement socket before the scheduled retry.
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    if (pendingByRequestId.size === 0) return;
    try {
      const url = new URL(socketPath, window.location.href);
      if (url.protocol === 'http:') url.protocol = 'ws:';
      else if (url.protocol === 'https:') url.protocol = 'wss:';
      else if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
        throw new Error(`Unsupported web app WebSocket protocol: ${url.protocol}`);
      }
      socket = new WebSocket(url);
      socket.binaryType = 'arraybuffer';
      ready = undefined;
    } catch (error) {
      rejectAll(error);
      return;
    }
    const connection = socket;
    const abandonedStorageSessions = new AbandonedStorageSessions();
    const protocolError = (message: string) => {
      if (socket !== connection) return;
      // Browser scripts cannot send close code 1002. Settle locally even if the peer never echoes the close.
      socket = undefined;
      ready = undefined;
      connection.close(4002, message);
      rejectAll(new HostedActionError(message, 'websocket_closed'));
    };
    socket.addEventListener('open', () => {
      if (socket !== connection) return;
      sendRaw({
        type: 'client.hello',
        protocolVersion: RIVET_WEB_APP_ACTION_PROTOCOL_VERSION,
        capabilities: [
          RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY,
          WEB_APP_CANCEL_REQUEST_CAPABILITY,
          ...(embedded ? [WEB_APP_PARENT_CAPABILITY] : []),
        ],
      });
    });
    socket.addEventListener('message', (event) => {
      if (socket !== connection) return;
      if (event.data instanceof ArrayBuffer) {
        const frame = decodeRivetWebAppStorageBinaryFrame(event.data);
        if (frame && abandonedStorageSessions.has(frame.storageSessionId)) return;
        const rpc = frame && storageBySession.get(frame.storageSessionId);
        if (!rpc) return protocolError('Unexpected browser storage frame');
        void rpc.handleBinary(frame).then((handled) => {
          if (!handled) protocolError('Unexpected browser storage frame');
        });
        return;
      }
      let value: unknown;
      try {
        value = JSON.parse(String(event.data));
      } catch {
        return protocolError('Invalid web app action message');
      }
      const message = parseRivetWebAppServerMessage(value);
      if (!message && !ready) return protocolError('Invalid web app action handshake');
      if (!message) return;
      if (message.type === 'server.ready') {
        if (ready) return;
        ready = message;
        reconnectAttempt = 0;
        for (const pending of pendingByRequestId.values()) sendPending(pending);
        return;
      }
      if (!ready || message.type === 'server.draining') return;
      if (message.type === 'parent.request') {
        pendingByRunId.get(message.runId)?.parentCalls?.handle(message);
        return;
      }
      if ('storageSessionId' in message) {
        const pending = pendingByRunId.get(message.runId);
        const rpc = pending?.storageRpc;
        if (!rpc || pending.message.requestId !== message.requestId) return;
        const existing = storageBySession.get(message.storageSessionId);
        if (existing && existing !== rpc) return protocolError('Conflicting browser storage session');
        if (!rpc.storageSessionId) storageBySession.set(message.storageSessionId, rpc);
        void rpc.handleMessage(message);
        return;
      }
      if (message.type === 'action.rejected') {
        const pending = pendingByRequestId.get(message.requestId);
        if (pending) settlePending(pending, () => pending.reject(new HostedActionError(message.error, message.code)));
        return;
      }
      if (message.type === 'run.rejected') {
        const pending = pendingByRunId.get(message.runId);
        if (pending) settlePending(pending, () => pending.reject(new HostedActionError(message.error, message.code)));
        return;
      }

      const pending = pendingByRequestId.get(message.requestId);
      if (!pending || message.sequence <= pending.lastSequence) return;
      if (pending.runId && pending.runId !== message.runId) return;
      if (message.type === 'action.accepted' && (pending.runId || pendingByRunId.has(message.runId))) return;
      pending.lastSequence = message.sequence;
      if (message.type === 'action.accepted') {
        pending.runId = message.runId;
        pendingByRunId.set(message.runId, pending);
        if (embedded && !pending.signal.aborted && supports(WEB_APP_PARENT_CAPABILITY))
          pending.parentCalls = new WebAppClientParentCalls(
            send,
            Math.min(ready.maxMessageBytes ?? Infinity, WEB_APP_PARENT_CALL_BYTES),
          );
        if (supports(RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY) && pending.browserStorage) {
          pending.storageRpc = new WebAppClientStorageRpc({
            bridge: pending.browserStorage,
            signal: pending.signal,
            requestId: pending.message.requestId,
            limits: ready.browserStorageRpcLimits,
            runId: message.runId,
            sendBinary,
            sendJson: send,
            onFatal(error) {
              const id = pending.storageRpc?.storageSessionId;
              if (id) abandonedStorageSessions.remember(id);
              if (pending.runId) send({ type: 'action.cancel', runId: pending.runId });
              settlePending(pending, () => pending.reject(error));
            },
          });
        }
        if (pending.signal.aborted) send({ type: 'action.cancel', runId: message.runId });
      } else if (message.type === 'action.progress') {
        pending.onProgress(message.progress);
      } else if (message.type === 'action.completed') {
        settlePending(pending, () =>
          pending.resolve({
            statePatch: message.statePatch,
            storagePatch: message.storagePatch,
            responseTrace: message.responseTrace,
          }),
        );
      } else if (message.type === 'action.failed') {
        settlePending(pending, () =>
          pending.reject(new HostedActionError(message.error, message.code, message.responseTrace)),
        );
      } else if (message.type === 'action.cancelled') {
        settlePending(pending, () => pending.reject(new DOMException('The action was cancelled.', 'AbortError')));
      } else if (message.type === 'action.interrupted') {
        settlePending(pending, () => pending.reject(new HostedActionError(message.error, 'action_interrupted')));
      }
    });
    socket.addEventListener('close', (event) => {
      if (socket !== connection) return;
      pendingByRequestId.forEach(detachCalls);
      socket = undefined;
      ready = undefined;
      if (isNonRetryableWebSocketClose(event.code)) {
        const message = event.reason.trim() || `Web app action connection closed (${event.code}).`;
        rejectAll(new HostedActionError(message, 'websocket_closed'));
        return;
      }
      if (!disposed && pendingByRequestId.size > 0) scheduleReconnect();
    });
  };

  return {
    survivesPageDetach: true,
    dispose() {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      socket?.close(1000, 'Page detached');
      socket = undefined;
      rejectAll(new DOMException('The page detached from the action.', 'AbortError'));
    },
    run({ browserStorage, componentId, onProgress, revisionKey, signal, state, storage }) {
      if (disposed) return Promise.reject(new Error('The web app action transport is closed.'));
      signal.throwIfAborted();
      const requestId = globalThis.crypto?.randomUUID?.() ?? `rivet-${Date.now()}-${Math.random()}`;
      return new Promise((resolve, reject) => {
        const pending: PendingAction = {
          abortListener: () => {
            pending.parentCalls?.dispose();
            pending.parentCalls = undefined;
            if (pending.runId) send({ type: 'action.cancel', runId: pending.runId });
            else if (!pending.startSent) settlePending(pending, () => reject(signal.reason));
            else cancelRequest(pending);
          },
          lastSequence: 0,
          message: {
            type: 'action.start',
            requestId,
            componentId,
            state,
            ...(revisionKey == null ? {} : { revisionKey }),
          },
          onProgress,
          browserStorage,
          legacyStorage: storage,
          reject,
          resolve,
          settled: false,
          signal,
          startSent: false,
        };
        pendingByRequestId.set(requestId, pending);
        signal.addEventListener('abort', pending.abortListener, { once: true });
        connect();
        sendPending(pending);
      });
    },
  };
}

function isNonRetryableWebSocketClose(code: number): boolean {
  return code === 1002 || code === 1003 || code === 1007 || code === 1008 || code === 1009;
}

const getActionFailureMessage = (response: Pick<Response, 'status' | 'statusText'>): string =>
  `${response.status} ${response.statusText || 'Action failed'}`;

async function readHostedActionResponse(response: Response): Promise<WebAppActionResponse> {
  const body = (await response.text()).trim();
  if (body) {
    try {
      const result: unknown = JSON.parse(body);
      if (typeof result === 'object' && result !== null && !Array.isArray(result)) {
        return result as WebAppActionResponse;
      }
    } catch {
      // Proxy and upstream failures may return HTML or plain text instead of action JSON.
    }
  }
  throw new Error(response.ok ? 'Action returned an invalid response.' : getActionFailureMessage(response));
}
