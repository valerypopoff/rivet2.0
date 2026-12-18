import {
  cloneRivetStoredValue,
  WEB_APP_PARENT_CALL_LIMIT,
  WEB_APP_PARENT_CALL_TIMEOUT_MS,
  type RivetWebAppServerMessage,
} from '@valerypopoff/rivet2-core/web-app-runtime';

export class WebAppClientParentCalls {
  private readonly ports = new Map<string, () => void>();
  constructor(
    private readonly send: (message: unknown) => boolean,
    private readonly maxBytes: number,
  ) {}

  handle(message: Extract<RivetWebAppServerMessage, { type: 'parent.request' }>): void {
    const { ports, send, maxBytes } = this;
    const { runId, callId, method, params } = message;
    if (ports.has(callId)) return;
    const failure = { type: 'parent.response', runId, callId, ok: false };
    if (typeof MessageChannel === 'undefined' || ports.size >= WEB_APP_PARENT_CALL_LIMIT) {
      send(failure);
      return;
    }
    const { port1, port2 } = new MessageChannel();
    const close = (): boolean => {
      if (ports.get(callId) !== close) return false;
      clearTimeout(timer);
      port1.close();
      ports.delete(callId);
      return true;
    };
    const timer = setTimeout(close, WEB_APP_PARENT_CALL_TIMEOUT_MS);
    ports.set(callId, close);
    port1.onmessage = ({ data }) => {
      if (!close()) return;
      try {
        const reply = {
          ...failure,
          ok: true,
          result: cloneRivetStoredValue(data, 'Parent reply', maxBytes),
        };
        send(new TextEncoder().encode(JSON.stringify(reply)).byteLength <= maxBytes ? reply : failure);
      } catch {
        send(failure);
      }
    };
    port1.onmessageerror = () => {
      if (close()) send(failure);
    };
    try {
      // The embedding site is chosen by the visitor. Only the transferred port can reply.
      window.parent.postMessage({ method, params }, '*', [port2]);
    } catch {
      close();
      port2.close();
      send(failure);
    }
  }

  dispose(): void {
    this.ports.forEach((close) => close());
  }
}
