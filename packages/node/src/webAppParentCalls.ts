import { nanoid } from 'nanoid';
import {
  cloneRivetStoredValue,
  jsonValueToDataValue,
  WEB_APP_PARENT_CALL_BYTES,
  WEB_APP_PARENT_CALL_LIMIT,
  WEB_APP_PARENT_CALL_TIMEOUT_MS,
  type DataValue,
  type RivetWebAppServerMessage,
  type WebAppParentResponse,
} from '@valerypopoff/rivet2-core';

// Parent operations are scoped to the initiating socket and never journaled or replayed.
export class WebAppParentCalls {
  readonly #pending = new Map<string, (reply?: WebAppParentResponse) => void>();
  #closed = false;

  constructor(
    readonly runId: string,
    readonly send: (request: RivetWebAppServerMessage) => boolean,
    readonly signal: AbortSignal,
  ) {
    signal.addEventListener('abort', this.dispose, { once: true });
  }

  call = async (...args: unknown[]): Promise<DataValue> => {
    const [method, params = null] = args;
    if (typeof method !== 'string' || !method.trim() || args.length > 2) {
      throw new Error('callParent expects a method name and optional JSON parameters.');
    }
    if (this.#closed || this.signal.aborted) throw new Error('Parent connection closed.');
    if (this.#pending.size >= WEB_APP_PARENT_CALL_LIMIT) throw new Error('Too many pending parent requests.');
    const callId = nanoid();
    const request = {
      type: 'parent.request',
      runId: this.runId,
      callId,
      method,
      params: cloneRivetStoredValue(params, 'Parent parameters', WEB_APP_PARENT_CALL_BYTES),
    } as const;
    if (Buffer.byteLength(JSON.stringify(request)) > WEB_APP_PARENT_CALL_BYTES)
      throw new Error('Parent request too large.');
    const reply = await new Promise<WebAppParentResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(callId);
        reject(new Error('Parent request timed out.'));
      }, WEB_APP_PARENT_CALL_TIMEOUT_MS);
      const finish = (message?: WebAppParentResponse) => {
        clearTimeout(timer);
        this.#pending.delete(callId);
        if (message) resolve(message);
        else reject(new Error('Parent connection closed.'));
      };
      this.#pending.set(callId, finish);
      try {
        if (!this.send(request)) finish();
      } catch {
        finish();
      }
    });
    if (!reply.ok) throw new Error('Parent request failed or returned an invalid reply.');
    if (Buffer.byteLength(JSON.stringify(reply)) > WEB_APP_PARENT_CALL_BYTES)
      throw new Error('Parent reply too large.');
    const value = cloneRivetStoredValue(reply.result, 'Parent reply');
    // An object with type and value fields is data, never a trusted Rivet envelope.
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? { type: 'object', value }
      : jsonValueToDataValue(value);
  };

  receive(message: WebAppParentResponse): void {
    if (message.runId !== this.runId) return;
    this.#pending.get(message.callId)?.(message);
  }

  dispose = (): void => {
    this.#closed = true;
    this.signal.removeEventListener('abort', this.dispose);
    for (const finish of this.#pending.values()) finish();
  };
}
