import type { UiComponentId } from './UiGraph.js';
import { normalizeGraphProgress, type GraphProgress } from './GraphProgress.js';
import { isAgentResponseTrace, type AgentResponseTrace } from './AgentResponseTrace.js';
import {
  RIVET_WEB_APP_BROWSER_STORAGE_DEFAULT_TRANSFER_TIMEOUT_MS,
  parseRivetWebAppBrowserStorageClientMessage,
  parseRivetWebAppBrowserStorageServerMessage,
  type RivetWebAppBrowserStorageClientMessage,
  type RivetWebAppBrowserStorageServerMessage,
  type RivetWebAppBrowserStorageRpcAdvertisedLimits,
} from './WebAppBrowserStorageRpc.js';

export const RIVET_WEB_APP_ACTION_PROTOCOL_VERSION = 1 as const;
export const WEB_APP_PARENT_CAPABILITY = 'parent-call-v1';
export const WEB_APP_CANCEL_REQUEST_CAPABILITY = 'cancel-request-v1';
export const WEB_APP_PARENT_CALL_BYTES = 512 * 1024;
export const WEB_APP_PARENT_CALL_TIMEOUT_MS = 30_000;
export const WEB_APP_PARENT_CALL_LIMIT = 16;

type ParentCall = { runId: string; callId: string };
export type WebAppParentResponse = ParentCall & { type: 'parent.response' } & (
    | { ok: true; result: unknown }
    | { ok: false }
  );

export type RivetWebAppActionStartMessage = {
  type: 'action.start';
  requestId: string;
  componentId: UiComponentId;
  revisionKey?: string;
  state: Record<string, unknown>;
  storage?: Record<string, unknown>;
  storageRpcVersion?: 2;
  parentCalls?: true;
};

export type RivetWebAppActionCancelMessage = {
  type: 'action.cancel';
  runId: string;
};

export type RivetWebAppRunResumeMessage = {
  type: 'run.resume';
  runId: string;
  lastSequence: number;
};

export type RivetWebAppClientHelloMessage = {
  type: 'client.hello';
  protocolVersion: typeof RIVET_WEB_APP_ACTION_PROTOCOL_VERSION;
  capabilities?: readonly string[];
};

export type RivetWebAppClientMessage =
  | { type: 'action.cancelRequest'; requestId: string }
  | WebAppParentResponse
  | RivetWebAppClientHelloMessage
  | RivetWebAppActionStartMessage
  | RivetWebAppActionCancelMessage
  | RivetWebAppRunResumeMessage
  | RivetWebAppBrowserStorageClientMessage;

type RunEventBase = {
  requestId: string;
  runId: string;
  sequence: number;
};

export type RivetWebAppServerMessage =
  | (ParentCall & { type: 'parent.request'; method: string; params: unknown })
  | {
      type: 'server.ready';
      protocolVersion: typeof RIVET_WEB_APP_ACTION_PROTOCOL_VERSION;
      capabilities?: readonly string[];
      maxMessageBytes?: number;
      browserStorageRpcLimits?: RivetWebAppBrowserStorageRpcAdvertisedLimits;
    }
  | ({ type: 'action.accepted' } & RunEventBase)
  | ({ type: 'action.progress'; progress: GraphProgress } & RunEventBase)
  | ({
      type: 'action.completed';
      statePatch: Record<string, unknown>;
      storagePatch?: Record<string, unknown>;
      responseTrace?: AgentResponseTrace;
    } & RunEventBase)
  | ({ type: 'action.failed'; error: string; code?: string; responseTrace?: AgentResponseTrace } & RunEventBase)
  | ({ type: 'action.cancelled' } & RunEventBase)
  | ({ type: 'action.interrupted'; error: string } & RunEventBase)
  | {
      type: 'action.rejected';
      requestId: string;
      error: string;
      code?: string;
    }
  | {
      type: 'run.rejected';
      runId: string;
      error: string;
      code?: string;
    }
  | {
      type: 'server.draining';
    }
  | RivetWebAppBrowserStorageServerMessage;

export type RivetWebAppRunEvent = Exclude<
  RivetWebAppServerMessage,
  | { type: 'server.ready' | 'action.rejected' | 'run.rejected' | 'server.draining' | 'parent.request' }
  | RivetWebAppBrowserStorageServerMessage
>;

export function parseRivetWebAppClientMessage(value: unknown): RivetWebAppClientMessage | undefined {
  if (!isRecord(value) || typeof value.type !== 'string') return undefined;
  const storageMessage = parseRivetWebAppBrowserStorageClientMessage(value);
  if (storageMessage) return storageMessage;

  switch (value.type) {
    case 'parent.response': {
      if (!isNonEmptyString(value.runId) || !isNonEmptyString(value.callId)) return undefined;
      const base = { type: value.type, runId: value.runId, callId: value.callId } as const;
      if (value.ok === false) return { ...base, ok: false };
      return value.ok === true && 'result' in value ? { ...base, ok: true, result: value.result } : undefined;
    }
    case 'client.hello':
      return value.protocolVersion === RIVET_WEB_APP_ACTION_PROTOCOL_VERSION
        ? {
            type: value.type,
            protocolVersion: value.protocolVersion,
            ...(isStringArray(value.capabilities) ? { capabilities: value.capabilities } : {}),
          }
        : undefined;
    case 'action.start':
      return isNonEmptyString(value.requestId) &&
        isNonEmptyString(value.componentId) &&
        isRecord(value.state) &&
        (value.storage == null || isRecord(value.storage)) &&
        (value.revisionKey == null || typeof value.revisionKey === 'string')
        ? {
            type: value.type,
            requestId: value.requestId,
            componentId: value.componentId as UiComponentId,
            state: value.state,
            ...(isRecord(value.storage) ? { storage: value.storage } : {}),
            ...(typeof value.revisionKey === 'string' ? { revisionKey: value.revisionKey } : {}),
            ...(value.storageRpcVersion === 2 ? { storageRpcVersion: 2 as const } : {}),
            ...(value.parentCalls === true ? { parentCalls: true } : {}),
          }
        : undefined;
    case 'action.cancelRequest':
      return isNonEmptyString(value.requestId) ? { type: value.type, requestId: value.requestId } : undefined;
    case 'action.cancel':
      return isNonEmptyString(value.runId) ? { type: value.type, runId: value.runId } : undefined;
    case 'run.resume':
      return isNonEmptyString(value.runId) &&
        typeof value.lastSequence === 'number' &&
        Number.isSafeInteger(value.lastSequence) &&
        value.lastSequence >= 0
        ? { type: value.type, runId: value.runId, lastSequence: value.lastSequence }
        : undefined;
    default:
      return undefined;
  }
}

export function parseRivetWebAppServerMessage(value: unknown): RivetWebAppServerMessage | undefined {
  if (!isRecord(value) || typeof value.type !== 'string') return undefined;
  const storageMessage = parseRivetWebAppBrowserStorageServerMessage(value);
  if (storageMessage) return storageMessage;
  if (value.type === 'parent.request') {
    return isNonEmptyString(value.runId) &&
      isNonEmptyString(value.callId) &&
      isNonEmptyString(value.method) &&
      'params' in value
      ? { type: value.type, runId: value.runId, callId: value.callId, method: value.method, params: value.params }
      : undefined;
  }

  if (value.type === 'server.ready') {
    if (value.protocolVersion !== RIVET_WEB_APP_ACTION_PROTOCOL_VERSION) return undefined;
    const browserStorageRpcLimits = parseBrowserStorageRpcLimits(value.browserStorageRpcLimits);
    if (value.browserStorageRpcLimits != null && !browserStorageRpcLimits) return undefined;
    return {
      type: value.type,
      protocolVersion: value.protocolVersion,
      ...(isStringArray(value.capabilities) ? { capabilities: value.capabilities } : {}),
      ...(isPositiveSafeInteger(value.maxMessageBytes) ? { maxMessageBytes: value.maxMessageBytes } : {}),
      ...(browserStorageRpcLimits ? { browserStorageRpcLimits } : {}),
    };
  }
  if (value.type === 'server.draining') return { type: value.type };
  if (value.type === 'action.rejected') {
    return isNonEmptyString(value.requestId) && isNonEmptyString(value.error)
      ? {
          type: value.type,
          requestId: value.requestId,
          error: value.error,
          ...(typeof value.code === 'string' ? { code: value.code } : {}),
        }
      : undefined;
  }
  if (value.type === 'run.rejected') {
    return isNonEmptyString(value.runId) && isNonEmptyString(value.error)
      ? {
          type: value.type,
          runId: value.runId,
          error: value.error,
          ...(typeof value.code === 'string' ? { code: value.code } : {}),
        }
      : undefined;
  }
  if (!hasRunEventBase(value)) return undefined;

  const base = {
    requestId: value.requestId,
    runId: value.runId,
    sequence: value.sequence,
  };
  switch (value.type) {
    case 'action.accepted':
    case 'action.cancelled':
      return { type: value.type, ...base };
    case 'action.progress': {
      if (!isRecord(value.progress)) return undefined;
      const progress = normalizeGraphProgress({
        message: typeof value.progress.message === 'string' ? value.progress.message : undefined,
        percent: typeof value.progress.percent === 'number' ? value.progress.percent : undefined,
      });
      return progress ? { type: value.type, ...base, progress } : undefined;
    }
    case 'action.completed':
      return isRecord(value.statePatch) && (value.storagePatch == null || isRecord(value.storagePatch))
        ? {
            type: value.type,
            ...base,
            statePatch: value.statePatch,
            ...(isRecord(value.storagePatch) ? { storagePatch: value.storagePatch } : {}),
            ...(isAgentResponseTrace(value.responseTrace) ? { responseTrace: value.responseTrace } : {}),
          }
        : undefined;
    case 'action.failed':
      return isNonEmptyString(value.error)
        ? {
            type: value.type,
            ...base,
            error: value.error,
            ...(typeof value.code === 'string' ? { code: value.code } : {}),
            ...(isAgentResponseTrace(value.responseTrace) ? { responseTrace: value.responseTrace } : {}),
          }
        : undefined;
    case 'action.interrupted':
      return isNonEmptyString(value.error) ? { type: value.type, ...base, error: value.error } : undefined;
    default:
      return undefined;
  }
}

export function isRivetWebAppRunTerminalEvent(event: RivetWebAppRunEvent): boolean {
  return (
    event.type === 'action.completed' ||
    event.type === 'action.failed' ||
    event.type === 'action.cancelled' ||
    event.type === 'action.interrupted'
  );
}

function hasRunEventBase(value: Record<string, unknown>): value is Record<string, unknown> & RunEventBase {
  return (
    isNonEmptyString(value.requestId) &&
    isNonEmptyString(value.runId) &&
    typeof value.sequence === 'number' &&
    Number.isSafeInteger(value.sequence) &&
    value.sequence > 0
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value != null && !Array.isArray(value);
}

function parseBrowserStorageRpcLimits(value: unknown): RivetWebAppBrowserStorageRpcAdvertisedLimits | undefined {
  if (!isRecord(value)) return undefined;
  if (
    !isPositiveSafeInteger(value.maxActionBytes) ||
    !isPositiveSafeInteger(value.maxValueBytes) ||
    value.maxValueBytes > value.maxActionBytes
  ) {
    return undefined;
  }
  if (value.transferTimeoutMs != null && !isPositiveSafeInteger(value.transferTimeoutMs)) return undefined;
  return {
    maxActionBytes: value.maxActionBytes,
    maxValueBytes: value.maxValueBytes,
    transferTimeoutMs: value.transferTimeoutMs ?? RIVET_WEB_APP_BROWSER_STORAGE_DEFAULT_TRANSFER_TIMEOUT_MS,
  };
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}
function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.length <= 16 && value.every((item) => typeof item === 'string' && item.length <= 100)
  );
}
