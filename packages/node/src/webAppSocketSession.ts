import type WebSocket from 'ws';
import {
  WEB_APP_PARENT_CAPABILITY,
  WEB_APP_CANCEL_REQUEST_CAPABILITY,
  RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY,
  RIVET_WEB_APP_ACTION_PROTOCOL_VERSION,
  parseRivetWebAppClientMessage,
  type RivetWebAppActionStartMessage,
  type WebAppParentResponse,
  type RivetWebAppBrowserStorageClientMessage,
  type RivetWebAppBrowserStorageRpcAdvertisedLimits,
} from '@valerypopoff/rivet2-core';
import { startWebSocketHeartbeat } from './webSocketHeartbeat.js';
import {
  getWebAppSocketMessageByteLength,
  isWebAppSocketMessageType,
  parseWebAppSocketMessage,
  readWebAppSocketRequestId,
  sendWebAppSocketMessage,
} from './webAppSocketProtocol.js';

export function attachWebAppSocketSession(
  socket: WebSocket,
  options: {
    isAuthorized?: () => boolean;
    handshakeTimeoutMs: number;
    heartbeatIntervalMs: number;
    heartbeatTimeoutMs: number;
    maxMessageBytes: number;
    browserStorageRpcLimits: RivetWebAppBrowserStorageRpcAdvertisedLimits;
    onActionCancel(target: { runId: string } | { requestId: string }): Promise<void>;
    onActionStart(message: RivetWebAppActionStartMessage): Promise<void>;
    onParentResponse(message: WebAppParentResponse): void;
    onCleanup(): void;
    onError(error: unknown): void;
    onInvalidMessage(requestId: string, error: Error): void;
    onRunResume(runId: string, lastSequence: number): Promise<void>;
    onStorageBinary(frame: WebSocket.RawData): void;
    onStorageMessage(message: RivetWebAppBrowserStorageClientMessage): void;
  },
): void {
  const heartbeat = startWebSocketHeartbeat(socket, {
    intervalMs: options.heartbeatIntervalMs,
    timeoutMs: options.heartbeatTimeoutMs,
  });
  let protocolReady = false;
  let capabilities: string[] = [];
  let handshakeTimeout: ReturnType<typeof setTimeout> | undefined;
  if (options.handshakeTimeoutMs > 0) {
    handshakeTimeout = setTimeout(() => {
      if (!protocolReady) socket.close(1002, 'Protocol handshake timed out');
    }, options.handshakeTimeoutMs);
    handshakeTimeout.unref?.();
  }

  const dispatch = (operation: Promise<void>, failureMessage: string): void => {
    void operation.catch((error) => {
      options.onError(error);
      socket.close(1011, failureMessage);
    });
  };

  socket.on('message', (raw, isBinary) => {
    if (options.isAuthorized) {
      let allowed = false;
      try {
        allowed = options.isAuthorized();
      } catch {
        /* fail closed */
      }
      if (!allowed) {
        socket.terminate();
        return;
      }
    }
    heartbeat.markActivity();
    if (isBinary) {
      if (!protocolReady || !capabilities.includes(RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY))
        return socket.close(1002, 'Storage RPC handshake required');
      options.onStorageBinary(raw);
      return;
    }
    if (getWebAppSocketMessageByteLength(raw) > options.maxMessageBytes) {
      socket.close(1009, 'Message too large');
      return;
    }
    const parsed = parseWebAppSocketMessage(raw);
    const message = parseRivetWebAppClientMessage(parsed);
    if (!message) {
      if (isWebAppSocketMessageType(parsed, 'client.hello')) {
        socket.close(1002, 'Unsupported protocol version');
      } else {
        options.onInvalidMessage(
          readWebAppSocketRequestId(parsed) ?? 'invalid-request',
          new Error('Invalid web app action message.'),
        );
      }
      return;
    }

    if (message.type === 'client.hello') {
      if (protocolReady) return socket.close(1002, 'Duplicate handshake');
      capabilities = [
        RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY,
        WEB_APP_PARENT_CAPABILITY,
        WEB_APP_CANCEL_REQUEST_CAPABILITY,
      ].filter((capability) => message.capabilities?.includes(capability));
      protocolReady = true;
      if (handshakeTimeout) {
        clearTimeout(handshakeTimeout);
        handshakeTimeout = undefined;
      }
      sendWebAppSocketMessage(socket, {
        type: 'server.ready',
        protocolVersion: RIVET_WEB_APP_ACTION_PROTOCOL_VERSION,
        maxMessageBytes: options.maxMessageBytes,
        ...(capabilities.length ? { capabilities } : {}),
        ...(capabilities.includes(RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY)
          ? {
              browserStorageRpcLimits: options.browserStorageRpcLimits,
            }
          : {}),
      });
      return;
    }
    if (!protocolReady) {
      socket.close(1002, 'Protocol handshake required');
      return;
    }

    if (message.type === 'action.start') {
      if (message.storageRpcVersion === 2 && !capabilities.includes(RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY)) {
        options.onInvalidMessage(message.requestId, new Error('Browser storage RPC v2 was not negotiated.'));
        return;
      }
      if (message.parentCalls && !capabilities.includes(WEB_APP_PARENT_CAPABILITY)) {
        options.onInvalidMessage(message.requestId, new Error('Parent calls were not negotiated.'));
        return;
      }
      dispatch(options.onActionStart(message), 'Action setup failed');
    } else if (message.type === 'parent.response') {
      options.onParentResponse(message);
    } else if (message.type === 'run.resume') {
      dispatch(options.onRunResume(message.runId, message.lastSequence), 'Run store failed');
    } else if (message.type === 'action.cancel' || message.type === 'action.cancelRequest') {
      if (message.type === 'action.cancelRequest' && !capabilities.includes(WEB_APP_CANCEL_REQUEST_CAPABILITY))
        return socket.close(1002, 'Request cancellation was not negotiated');
      dispatch(options.onActionCancel(message), 'Run store failed');
    } else {
      options.onStorageMessage(message);
    }
  });

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (handshakeTimeout) clearTimeout(handshakeTimeout);
    heartbeat.stop();
    options.onCleanup();
  };
  socket.once('close', cleanup);
  socket.once('error', cleanup);
}
