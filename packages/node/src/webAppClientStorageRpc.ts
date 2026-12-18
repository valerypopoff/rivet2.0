import {
  RIVET_WEB_APP_BROWSER_STORAGE_DEFAULT_MAX_ACTION_BYTES,
  RIVET_WEB_APP_BROWSER_STORAGE_DEFAULT_MAX_VALUE_BYTES,
  RIVET_WEB_APP_BROWSER_STORAGE_DEFAULT_TRANSFER_TIMEOUT_MS,
  RIVET_WEB_APP_BROWSER_STORAGE_TRANSFER_CHUNK_BYTES,
  createRivetWebAppStorageTransferId,
  type decodeRivetWebAppStorageBinaryFrame,
  deserializeRivetWebAppStoredValuePatch,
  encodeRivetWebAppStorageBinaryFrame,
  serializeRivetWebAppStoredValue,
  splitRivetWebAppStorageTransfer,
  type RivetWebAppBrowserStorageClientMessage,
  type RivetWebAppBrowserStorageRpcAdvertisedLimits,
  type RivetWebAppBrowserStorageServerMessage,
} from '@valerypopoff/rivet2-core/web-app-runtime';
import type { RivetStoredValue, RivetStoredValueRecord } from '@valerypopoff/rivet2-core';

class BrowserStorageClientLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrowserStorageClientLimitError';
  }
}

export type HostedBrowserStorageBridge = Readonly<{
  clearTransportIncompatibility?(): void;
  commit(patch: RivetStoredValueRecord, signal: AbortSignal): Promise<void>;
  get(key: string): Promise<RivetStoredValue | undefined>;
  loadSnapshot(): Promise<RivetStoredValueRecord>;
  reportTransportIncompatibility?(message: string): void;
}>;

type IncomingCommit = {
  byteLength: number;
  chunks: Uint8Array[];
  expectedChunkIndex: number;
  receivedBytes: number;
  timer: ReturnType<typeof setTimeout>;
  transferId: string;
};

/** Browser-side half of one action's storage RPC. No payload leaves this object except over its owning socket. */
export class WebAppClientStorageRpc {
  readonly #bridge: HostedBrowserStorageBridge;
  readonly #requestId: string;
  readonly #runId: string;
  readonly #sendJson: (message: RivetWebAppBrowserStorageClientMessage) => boolean;
  readonly #sendBinary: (frame: Uint8Array) => boolean;
  readonly #onFatal: (error: Error) => void;
  readonly #limits: RivetWebAppBrowserStorageRpcAdvertisedLimits;
  #incomingCommit: IncomingCommit | undefined;
  #storageSessionId: string | undefined;
  #transferredBytes = 0;
  readonly #lifetime = new AbortController();
  readonly #signal?: AbortSignal;

  get storageSessionId(): string | undefined {
    return this.#storageSessionId;
  }

  constructor(options: {
    bridge: HostedBrowserStorageBridge;
    signal?: AbortSignal;
    limits?: RivetWebAppBrowserStorageRpcAdvertisedLimits;
    onFatal(error: Error): void;
    requestId: string;
    runId: string;
    sendBinary(frame: Uint8Array): boolean;
    sendJson(message: RivetWebAppBrowserStorageClientMessage): boolean;
  }) {
    this.#bridge = options.bridge;
    this.#signal = options.signal;
    this.#requestId = options.requestId;
    this.#runId = options.runId;
    this.#sendJson = options.sendJson;
    this.#sendBinary = options.sendBinary;
    this.#onFatal = options.onFatal;
    this.#limits = options.limits ?? {
      maxActionBytes: RIVET_WEB_APP_BROWSER_STORAGE_DEFAULT_MAX_ACTION_BYTES,
      maxValueBytes: RIVET_WEB_APP_BROWSER_STORAGE_DEFAULT_MAX_VALUE_BYTES,
      transferTimeoutMs: RIVET_WEB_APP_BROWSER_STORAGE_DEFAULT_TRANSFER_TIMEOUT_MS,
    };
    assertPositiveSafeInteger(this.#limits.maxActionBytes, 'maxActionBytes');
    assertPositiveSafeInteger(this.#limits.maxValueBytes, 'maxValueBytes');
    assertPositiveSafeInteger(this.#limits.transferTimeoutMs, 'transferTimeoutMs');
    if (this.#limits.maxValueBytes > this.#limits.maxActionBytes) {
      throw new RangeError('maxValueBytes cannot exceed maxActionBytes.');
    }
  }

  async handleMessage(message: RivetWebAppBrowserStorageServerMessage): Promise<void> {
    if (this.#lifetime.signal.aborted || message.requestId !== this.#requestId || message.runId !== this.#runId) return;
    if (this.#storageSessionId && this.#storageSessionId !== message.storageSessionId) {
      return this.#fail('The server sent browser storage data for another action.');
    }
    this.#storageSessionId = message.storageSessionId;
    if (this.#signal?.aborted) return;
    if (message.type === 'storage.get') {
      await this.#sendValue(message.storageRequestId, message.key);
      return;
    }
    if (message.type === 'storage.commit.start') {
      if (this.#incomingCommit) return this.#fail('The server started overlapping browser storage transfers.');
      if (
        message.byteLength < 1 ||
        message.byteLength > this.#limits.maxActionBytes ||
        message.chunkCount !== expectedChunkCount(message.byteLength)
      ) {
        return this.#fail('The server declared an invalid browser storage commit.');
      }
      try {
        this.#reserveBytes(message.byteLength);
      } catch (error) {
        const failure =
          error instanceof Error
            ? error
            : new BrowserStorageClientLimitError('Browser storage transfer limit exceeded.');
        this.#sendError('storage_too_large', failure.message, false, message.transferId);
        this.#fail(failure.message);
        return;
      }
      this.#incomingCommit = {
        byteLength: message.byteLength,
        chunks: [],
        expectedChunkIndex: 0,
        receivedBytes: 0,
        timer: setTimeout(() => {
          if (this.#signal?.aborted) return this.#clearIncomingCommit();
          this.#sendError('storage_unavailable', 'Browser storage commit timed out.', true, message.transferId);
          this.#fail('Browser storage commit timed out.');
        }, this.#limits.transferTimeoutMs),
        transferId: message.transferId,
      };
      return;
    }
    if (message.type === 'storage.error') {
      this.#fail(message.error || 'The server rejected a browser storage transfer.');
    }
  }

  async handleBinary(decoded: ReturnType<typeof decodeRivetWebAppStorageBinaryFrame>): Promise<boolean> {
    if (this.#lifetime.signal.aborted) return false;
    if (!decoded || decoded.storageSessionId !== this.#storageSessionId) return false;
    if (this.#signal?.aborted) {
      this.#clearIncomingCommit();
      return true;
    }
    const incoming = this.#incomingCommit;
    if (!incoming || incoming.transferId !== decoded.transferId) {
      return false;
    }
    const received = incoming.receivedBytes + decoded.bytes.byteLength;
    if (
      decoded.chunkIndex !== incoming.expectedChunkIndex ||
      decoded.bytes.byteLength > RIVET_WEB_APP_BROWSER_STORAGE_TRANSFER_CHUNK_BYTES ||
      received > incoming.byteLength
    ) {
      this.#fail('The server sent missing, out-of-order, or oversized browser storage chunks.');
      return true;
    }
    incoming.receivedBytes = received;
    incoming.chunks.push(decoded.bytes);
    incoming.expectedChunkIndex += 1;
    if (incoming.expectedChunkIndex === expectedChunkCount(incoming.byteLength)) {
      if (received !== incoming.byteLength) {
        this.#fail('The browser storage commit did not match its declared size.');
        return true;
      }
      try {
        const patch = deserializeRivetWebAppStoredValuePatch(concatenateChunks(incoming.chunks, incoming.byteLength));
        for (const value of Object.values(patch)) {
          if (serializeRivetWebAppStoredValue(value).byteLength > this.#limits.maxValueBytes) {
            throw new BrowserStorageClientLimitError('A browser Stored Value exceeds the supported maximum size.');
          }
        }
        const lifetime = this.#lifetime.signal;
        await this.#bridge.commit(patch, this.#signal ? AbortSignal.any([this.#signal, lifetime]) : lifetime);
        if (this.#lifetime.signal.aborted || this.#incomingCommit !== incoming) return true;
        this.#clearIncomingCommit();
        if (this.#signal?.aborted) return true;
        if (
          !this.#sendJson({
            type: 'storage.commit.ack',
            requestId: this.#requestId,
            runId: this.#runId,
            storageSessionId: this.#storageSessionId,
            transferId: incoming.transferId,
          })
        ) {
          this.#fail('The browser storage connection closed before commit acknowledgement.');
        }
      } catch (error) {
        if (this.#lifetime.signal.aborted || this.#incomingCommit !== incoming) return true;
        if (this.#signal?.aborted) {
          this.#clearIncomingCommit();
          return true;
        }
        const isLimitError = error instanceof BrowserStorageClientLimitError;
        const message = isLimitError ? error.message : 'Browser storage could not durably commit this action.';
        this.#clearIncomingCommit();
        this.#sendError(
          isLimitError ? 'storage_too_large' : 'storage_unavailable',
          message,
          !isLimitError,
          incoming.transferId,
        );
        this.#fail(message);
      }
    }
    return true;
  }

  dispose(): void {
    this.#lifetime.abort();
    this.#clearIncomingCommit();
  }

  async #sendValue(storageRequestId: string, key: string): Promise<void> {
    try {
      const value = await this.#bridge.get(key);
      if (this.#lifetime.signal.aborted || this.#signal?.aborted) return;
      const found = value !== undefined;
      const bytes = found ? serializeRivetWebAppStoredValue(value) : new Uint8Array();
      if (bytes.byteLength > this.#limits.maxValueBytes) {
        this.#sendError(
          'storage_too_large',
          'A browser Stored Value exceeds the supported maximum size.',
          false,
          undefined,
          storageRequestId,
        );
        return;
      }
      this.#reserveBytes(bytes.byteLength);
      const transferId = createRivetWebAppStorageTransferId();
      const chunks = splitRivetWebAppStorageTransfer(bytes);
      if (
        !this.#sendJson({
          type: 'storage.transfer.start',
          requestId: this.#requestId,
          runId: this.#runId,
          storageSessionId: this.#storageSessionId!,
          storageRequestId,
          transferId,
          byteLength: bytes.byteLength,
          chunkCount: chunks.length,
          found,
        }) ||
        chunks.some(
          (chunk, index) =>
            !this.#sendBinary(encodeRivetWebAppStorageBinaryFrame(this.#storageSessionId!, transferId, index, chunk)),
        )
      ) {
        this.#fail('The browser storage connection closed during transfer.');
      }
    } catch (error) {
      if (this.#lifetime.signal.aborted || this.#signal?.aborted) return;
      if (error instanceof BrowserStorageClientLimitError) {
        this.#sendError('storage_too_large', error.message, false, undefined, storageRequestId);
        return;
      }
      this.#sendError(
        'storage_unavailable',
        'Browser storage could not read the requested value.',
        true,
        undefined,
        storageRequestId,
      );
    }
  }

  #reserveBytes(byteLength: number): void {
    if (this.#transferredBytes + byteLength > this.#limits.maxActionBytes) {
      throw new BrowserStorageClientLimitError('Browser storage transfers exceeded the per-action limit.');
    }
    this.#transferredBytes += byteLength;
  }

  #sendError(
    code: Extract<RivetWebAppBrowserStorageClientMessage, { type: 'storage.error' }>['code'],
    error: string,
    retryable: boolean,
    transferId?: string,
    storageRequestId?: string,
  ): void {
    this.#sendJson({
      type: 'storage.error',
      requestId: this.#requestId,
      runId: this.#runId,
      storageSessionId: this.#storageSessionId!,
      code,
      error,
      retryable,
      ...(transferId ? { transferId } : {}),
      ...(storageRequestId ? { storageRequestId } : {}),
    });
  }

  #fail(message: string): void {
    if (this.#lifetime.signal.aborted) return;
    this.dispose();
    this.#onFatal(new Error(message));
  }

  #clearIncomingCommit(): void {
    const incoming = this.#incomingCommit;
    this.#incomingCommit = undefined;
    if (incoming) clearTimeout(incoming.timer);
  }
}

function expectedChunkCount(byteLength: number): number {
  return byteLength === 0 ? 0 : Math.ceil(byteLength / RIVET_WEB_APP_BROWSER_STORAGE_TRANSFER_CHUNK_BYTES);
}

function concatenateChunks(chunks: readonly Uint8Array[], byteLength: number): Uint8Array {
  const result = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function assertPositiveSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${name} must be a positive safe integer.`);
}
