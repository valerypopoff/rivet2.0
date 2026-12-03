import { normalizeGraphProgress } from '@valerypopoff/rivet2-core';
import { sanitizeDebuggerPayloadForTransport } from './debuggerPayloadSanitizer.js';

const DIAGNOSTIC_FRAME_LIMIT = 64 * 1024;
const MAX_VISITS = (48 * 1024) / 8; // Original traversal allowance: eight units per visited value.
type Encoded = { payload: string; bytes: number; incomplete: boolean; identityOmitted?: true };

type Envelope = Record<string, any>;

/** Measure the sequenced wire representation. Compact authored snapshots before omitting observations. */
export function encodeDebuggerDiagnostic(envelope: Envelope): Encoded {
  // On wire overflow, reuse the prepared representation on the next attempt. This
  // neither calls a user serializer twice nor escapes transport sentinels twice.
  let current = envelope;
  let prepared = false;
  function attempt(candidate: Envelope): Encoded | undefined {
    if (!withinInputBounds(candidate, DIAGNOSTIC_FRAME_LIMIT)) return;
    current = prepared ? candidate : (sanitizeDebuggerPayloadForTransport(candidate) as Envelope);
    prepared = true;
    const payload = JSON.stringify(current);
    const bytes = Buffer.byteLength(payload);
    if (bytes < DIAGNOSTIC_FRAME_LIMIT) return { payload, bytes, incomplete: current.diagnosticsIncomplete === true };
  }

  const full = attempt(current);
  if (full) return full;
  const source = current.data;
  if (source && typeof source === 'object') {
    const authored = compactAuthored(source);
    if (Object.keys(authored).length) {
      const compact = attempt({ ...current, data: { ...source, ...authored } });
      if (compact) return compact;
    }
  }
  const omitted = attempt({ ...current, data: omitObservedValues(current.data), diagnosticsIncomplete: true });
  if (omitted) return omitted;

  // The remaining identity itself exceeds the limit. Only keep bounded routing fields.
  const payload = JSON.stringify({
    message: 'trace',
    requestId:
      typeof envelope.requestId === 'string' && envelope.requestId.length <= 200 ? envelope.requestId : undefined,
    rivetSequence: envelope.rivetSequence,
    data: 'Some run details were omitted.',
    diagnosticsIncomplete: true,
  });
  return { payload, bytes: Buffer.byteLength(payload), incomplete: true, identityOmitted: true };
}

function compactAuthored(source: Envelope) {
  const metadata = (value: any) => ({
    id: value?.id,
    ...(typeof value?.name === 'string' ? { name: value.name.slice(0, 256) } : {}),
    ...(typeof value?.title === 'string' ? { title: value.title.slice(0, 256) } : {}),
  });
  const graph = (value: any) => ({ metadata: metadata(value?.metadata), nodes: [], connections: [] });
  const compactNode = source.node && {
    id: source.node.id,
    type: source.node.type,
    title: String(source.node.title ?? '').slice(0, 256),
    isSplitRun: source.node.isSplitRun,
    data: {},
    visualData: {},
  };
  return {
    ...(source.node ? { node: compactNode } : {}),
    ...(source.graph ? { graph: graph(source.graph) } : {}),
    ...(source.startGraph ? { startGraph: graph(source.startGraph) } : {}),
    ...(source.project ? { project: { metadata: metadata(source.project.metadata), graphs: {}, plugins: [] } } : {}),
  };
}

function omitObservedValues(source: any) {
  if (!source || typeof source !== 'object') return typeof source === 'string' ? source.slice(0, 2048) : {};
  const data: Record<string, any> = {};
  for (const key of [
    'execution',
    'processId',
    'index',
    'resultOrigin',
    'durationMs',
    'streamingWatchTerminal',
    'successful',
  ])
    if (source[key] !== undefined && withinInputBounds(source[key], 4096)) data[key] = source[key];
  Object.assign(data, compactAuthored(source));
  for (const key of ['inputs', 'outputs', 'contextValues']) if (key in source) data[key] = {};
  if (source.error !== undefined) data.error = String(source.error).slice(0, 2048);
  if (source.reason !== undefined) data.reason = String(source.reason).slice(0, 2048);
  if (source.progress) data.progress = normalizeGraphProgress(source.progress);
  return data;
}

// A structural preflight keeps enormous inputs away from JSON serialization.
// Raw string length is a lower bound on encoded bytes. Track the original
// node visit limit separately so compact arrays/objects cannot consume unbounded work.
function withinInputBounds(value: unknown, budget: number): boolean {
  let remaining = budget;
  let visits = Math.min(MAX_VISITS, budget / 8);
  // Retain the conservative allowance for identifiers/provenance in an omission notice.
  const conservative = budget !== DIAGNOSTIC_FRAME_LIMIT;
  const stringWeight = conservative ? 6 : 1;
  const seen = new WeakSet<object>();
  function visit(item: unknown, depth: number): boolean {
    if (--visits < 0 || depth > 32 || (conservative && (remaining -= 8) < 0)) return false;
    if (typeof item === 'string') return (remaining -= item.length * stringWeight) >= 0;
    if (typeof item === 'number') return (remaining -= String(item).length) >= 0;
    if (typeof item !== 'object' || item === null) return true;
    if (Array.isArray(item) && item.length > visits) return false;
    if (ArrayBuffer.isView(item) && item.byteLength > remaining) return false;
    if (seen.has(item)) return false;
    seen.add(item);
    if (Array.isArray(item)) {
      for (let i = 0; i < item.length; i++) if (!visit(item[i], depth + 1)) return false;
    } else {
      for (const key of Object.keys(item)) {
        if ((remaining -= key.length * stringWeight) < 0 || !visit((item as Record<string, unknown>)[key], depth + 1))
          return false;
      }
    }
    seen.delete(item);
    return true;
  }
  try {
    return visit(value, 0);
  } catch {
    return false;
  }
}
