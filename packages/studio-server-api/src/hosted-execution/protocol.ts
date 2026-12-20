import { deserialize, serialize } from 'node:v8';
import type {
  Project,
  GraphId,
  LooseDataValue,
  NodeCreateProcessorOptions,
  RunRivetWebAppActionOptions,
  AgentResponseTrace,
} from '@valerypopoff/rivet2-node';
import type { WebAppHttpAction } from '../routes/workflows/web-app-http-result.js';
import type { ExecutionSessionResult } from '../routes/workflows/execution-session.js';
import type { ManagedCodeRunnerTelemetrySnapshot } from '../runtime-libraries/managed-code-runner.js';
import type { EvaluationGraphExecution } from '@valerypopoff/rivet2-evaluations';
import type { EncodedSubgraphProjectRun } from '../routes/workflows/subgraph-recordings.js';

export const HOSTED_EXECUTION_PROTOCOL = 5;
export type RootCaptureTurn = { turnId: string; characters: number };
export type ChildRecordingTransfer = {
  turnId: string;
  run: Omit<EncodedSubgraphProjectRun, 'recorder'>;
};
export const MAX_EXECUTION_FRAME_BYTES = 256 * 1024 * 1024;
export type ExecutionFailure = { name: string; message: string; stack?: string; status?: number; code?: string };
export type ExecutionDefinition = { key: string; project: Project; projectPath: string };
export type ExecutionCapabilities = {
  dataset: string;
  health: boolean;
  references: boolean;
  subgraphs: boolean;
  storedValues?: boolean;
  parentCalls?: boolean;
  workflowEvents?: boolean;
  workflowEventReads?: boolean;
  childRecording?: { includeTrace?: boolean; includePartialOutputs?: boolean; encoded?: boolean };
};
export type ExecutionRequest = {
  purpose?: 'scheduled' | 'evaluation' | 'web-app' | 'web-app-http';
  action?: Pick<
    RunRivetWebAppActionOptions,
    'uiGraph' | 'componentId' | 'revisionKey' | 'requestRevisionKey' | 'state' | 'storage'
  > & { overrideInputs: boolean };
  httpAction?: WebAppHttpAction;
  evaluation?: NodeCreateProcessorOptions['evaluation'];
  definition: string;
  inputs: Record<string, LooseDataValue>;
  context: Record<string, LooseDataValue>;
  environment: NodeCreateProcessorOptions['executionEnvironment'];
  capabilities: ExecutionCapabilities;
  graph?: GraphId;
  recording: boolean;
  recordingOptions: { includeTrace?: boolean; includePartialOutputs?: boolean };
  correlationId: string;
  /** Parent monotonic request start; validated against the child clock at startup. */
  requestStartedNs: bigint;
  telemetry?: boolean;
  profile?: boolean;
  observe?: boolean;
  progress?: boolean;
};
/** The supervisor binds the resolved definition and grants run capabilities. */
export type ExecutionInput = Omit<ExecutionRequest, 'definition' | 'capabilities'>;
/** Diagnostic-only local durations. These are not used for timeout decisions. */
export type ExecutionProfile = {
  setupMs: number;
  foregroundMs: number;
  executionMs: number;
  responseEncodingMs: number;
  captureMs: number;
  calls: Record<string, { count: number; durationMs: number }>;
};
export type ExecutionResult = {
  rootRunCompletion?: ExecutionSessionResult['rootRunCompletion'];
  evaluation?: EvaluationGraphExecution;
  interactiveInput?: boolean;
  responseTrace?: AgentResponseTrace;
  invoked: boolean;
  createdAt: string;
  status: ExecutionSessionResult['status'];
  durationMs: number;
  cost?: ExecutionSessionResult['cost'];
  failure?: ExecutionFailure;
  recordingId?: string;
  captureError?: ExecutionFailure;
  telemetry?: ManagedCodeRunnerTelemetrySnapshot;
  profile?: ExecutionProfile;
};
export type ExecutionMessage =
  | { type: 'bootstrap'; nowNs: bigint }
  | { type: 'activate' }
  | { type: 'ready'; nowNs: bigint }
  | { type: 'define'; id: number; definition: ExecutionDefinition }
  | { type: 'defined'; id: number; key: string; cached: boolean; evicted: string[] }
  | { type: 'start'; id: number; request: ExecutionRequest }
  | { type: 'abort'; id: number }
  | { type: 'debug-control'; id: number; control: 'pause' | 'resume' | 'input' | 'preload'; args: unknown[] }
  | { type: 'debug-event'; id: number; json: string; prompt?: number }
  | {
      type: 'foreground';
      id: number;
      graphSettled?: boolean;
      json: string | undefined;
      durationMs: number;
      telemetry?: ManagedCodeRunnerTelemetrySnapshot;
    }
  | { type: 'result'; id: number; result: ExecutionResult }
  | { type: 'call'; id: number; callId: number; method: string; args: unknown[] }
  | { type: 'reply'; id: number; callId: number; value?: unknown; error?: ExecutionFailure }
  | { type: 'fatal'; error: ExecutionFailure }
  | { type: 'close' };

export function executionFailure(error: unknown): ExecutionFailure {
  try {
    if (error instanceof Error) {
      const extra = error as Error & { status?: unknown; code?: unknown };
      return {
        name: error.name,
        message: error.message,
        stack: error.stack,
        ...(typeof extra.status === 'number' ? { status: extra.status } : {}),
        ...(typeof extra.code === 'string' ? { code: extra.code } : {}),
      };
    }
    return { name: 'Error', message: String(error) };
  } catch {
    return { name: 'Error', message: 'Execution failure could not be serialized.' };
  }
}
export function restoreExecutionFailure(error: ExecutionFailure): Error {
  return Object.assign(new Error(error.message), error);
}
/** Encode exactly once before IPC. Node transports this byte buffer without
 * traversing a project/value graph a second time. */
export function encodeExecutionMessage(message: ExecutionMessage): Buffer {
  const bytes = serialize({ version: HOSTED_EXECUTION_PROTOCOL, message });
  if (bytes.byteLength > MAX_EXECUTION_FRAME_BYTES) throw new Error('Execution transport capacity exceeded.');
  return bytes;
}
export function decodeExecutionMessage(data: unknown): ExecutionMessage {
  if (!Buffer.isBuffer(data) || data.byteLength > MAX_EXECUTION_FRAME_BYTES)
    throw new Error('Invalid execution frame.');
  const packet = deserialize(data) as { version?: unknown; message?: { type?: unknown } };
  if (packet?.version !== HOSTED_EXECUTION_PROTOCOL || !packet.message || typeof packet.message.type !== 'string')
    throw new Error('Incompatible execution frame.');
  validateMessage(packet.message);
  return packet.message as ExecutionMessage;
}

function validateMessage(message: { type?: unknown }): void {
  const value = message as Record<string, unknown>;
  const object = (item: unknown): item is Record<string, unknown> =>
    typeof item === 'object' && item !== null && !Array.isArray(item);
  const id = (item: unknown) => Number.isSafeInteger(item) && (item as number) > 0;
  const text = (item: unknown) => typeof item === 'string';
  const duration = (item: unknown) => typeof item === 'number' && Number.isFinite(item) && item >= 0;
  const booleanFields = (item: unknown, keys: string[], optional = false) =>
    object(item) && keys.every((key) => typeof item[key] === 'boolean' || (optional && item[key] === undefined));
  const failure = (item: unknown) =>
    object(item) &&
    text(item.name) &&
    text(item.message) &&
    (item.stack === undefined || text(item.stack)) &&
    (item.status === undefined || duration(item.status)) &&
    (item.code === undefined || text(item.code));
  const telemetry = (item: unknown) =>
    item === undefined ||
    (object(item) &&
      [
        'calls',
        'requireCalls',
        'rivetCalls',
        'fetchCalls',
        'processCalls',
        'consoleCalls',
        'prepareCalls',
        'prepareMs',
        'compileCalls',
        'compileMs',
        'executeMs',
        'cacheHits',
        'cacheMisses',
        'cacheSize',
      ].every((key) => duration(item[key])) &&
      booleanFields(item, ['cacheEnabled', 'forcePrepareEveryCode']));
  const profile = (item: unknown) =>
    item === undefined ||
    (object(item) &&
      ['setupMs', 'foregroundMs', 'executionMs', 'responseEncodingMs', 'captureMs'].every((key) =>
        duration(item[key]),
      ) &&
      object(item.calls) &&
      Object.values(item.calls).every((call) => object(call) && id(call.count) && duration(call.durationMs)));
  const require = (valid: boolean) => {
    if (!valid) throw new Error('Invalid execution message.');
  };
  if (value.type === 'ready' || value.type === 'bootstrap') {
    require(typeof value.nowNs === 'bigint');
    return;
  }
  if (value.type === 'close' || value.type === 'activate') return;
  if (value.type === 'fatal') {
    require(failure(value.error));
    return;
  }
  require(id(value.id));
  switch (value.type) {
    case 'abort':
      return;
    case 'debug-control':
      require(['pause', 'resume', 'input', 'preload'].includes(value.control as string) && Array.isArray(value.args));
      return;
    case 'debug-event':
      require(text(value.json) && (value.prompt === undefined || id(value.prompt)));
      return;
    case 'define': {
      const definition = value.definition;
      require(
        object(definition) &&
          text(definition.key) &&
          !!definition.key &&
          text(definition.projectPath) &&
          object(definition.project) &&
          object(definition.project.metadata) &&
          object(definition.project.graphs),
      );
      return;
    }
    case 'defined':
      require(
        text(value.key) &&
          typeof value.cached === 'boolean' &&
          Array.isArray(value.evicted) &&
          value.evicted.every(text),
      );
      return;
    case 'start': {
      const request = value.request;
      require(
        object(request) &&
          (request.purpose === undefined ||
            ['scheduled', 'evaluation', 'web-app', 'web-app-http'].includes(request.purpose as string)) &&
          (request.action === undefined ||
            (object(request.action) &&
              object(request.action.uiGraph) &&
              typeof request.action.overrideInputs === 'boolean')) &&
          (request.httpAction === undefined ||
            (object(request.httpAction) &&
              object(request.httpAction.component) &&
              object(request.httpAction.component.action) &&
              typeof request.httpAction.includeOutputs === 'boolean' &&
              (request.httpAction.chatState === undefined || object(request.httpAction.chatState)) &&
              (request.httpAction.browserStorage === undefined || object(request.httpAction.browserStorage)))) &&
          (request.evaluation === undefined || object(request.evaluation)) &&
          text(request.definition) &&
          object(request.inputs) &&
          object(request.context) &&
          (request.environment === undefined || object(request.environment)) &&
          object(request.capabilities) &&
          text(request.capabilities.dataset) &&
          booleanFields(request.capabilities, ['health', 'references', 'subgraphs']) &&
          booleanFields(
            request.capabilities,
            ['storedValues', 'parentCalls', 'workflowEvents', 'workflowEventReads'],
            true,
          ) &&
          (request.capabilities.childRecording === undefined ||
            booleanFields(
              request.capabilities.childRecording,
              ['includeTrace', 'includePartialOutputs', 'encoded'],
              true,
            )) &&
          (request.graph === undefined || text(request.graph)) &&
          typeof request.recording === 'boolean' &&
          object(request.recordingOptions) &&
          booleanFields(request.recordingOptions, ['includeTrace', 'includePartialOutputs'], true) &&
          text(request.correlationId) &&
          typeof request.requestStartedNs === 'bigint' &&
          (request.telemetry === undefined || typeof request.telemetry === 'boolean') &&
          (request.profile === undefined || typeof request.profile === 'boolean') &&
          (request.observe === undefined || typeof request.observe === 'boolean') &&
          (request.progress === undefined || typeof request.progress === 'boolean'),
      );
      return;
    }
    case 'foreground':
      require(
        (value.json === undefined || text(value.json)) &&
          (value.graphSettled === undefined || typeof value.graphSettled === 'boolean') &&
          duration(value.durationMs) &&
          telemetry(value.telemetry),
      );
      return;
    case 'result': {
      const result = value.result;
      require(
        object(result) &&
          (result.rootRunCompletion === undefined ||
            (object(result.rootRunCompletion) &&
              object(result.rootRunCompletion.execution) &&
              text(result.rootRunCompletion.execution.rootRunId) &&
              text(result.rootRunCompletion.execution.projectId) &&
              result.rootRunCompletion.execution.parentGraphRunId == null &&
              ['succeeded', 'failed', 'suspicious'].includes(result.rootRunCompletion.status as string) &&
              (result.rootRunCompletion.durationMs === null || duration(result.rootRunCompletion.durationMs)))) &&
          (result.interactiveInput === undefined || typeof result.interactiveInput === 'boolean') &&
          (result.evaluation === undefined ||
            (object(result.evaluation) && object(result.evaluation.outputs) && object(result.evaluation.metrics))) &&
          typeof result.invoked === 'boolean' &&
          text(result.createdAt) &&
          ['succeeded', 'failed', 'suspicious'].includes(result.status as string) &&
          duration(result.durationMs) &&
          (result.recordingId === undefined || text(result.recordingId)) &&
          (result.failure === undefined || failure(result.failure)) &&
          (result.captureError === undefined || failure(result.captureError)) &&
          telemetry(result.telemetry) &&
          profile(result.profile),
      );
      return;
    }
    case 'call':
      require(id(value.callId) && text(value.method) && Array.isArray(value.args));
      return;
    case 'reply':
      require(id(value.callId) && (value.error === undefined || failure(value.error)));
      return;
    default:
      throw new Error('Unknown execution message.');
  }
}
