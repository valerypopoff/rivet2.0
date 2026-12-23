import { cloneDeep } from 'lodash-es';
import {
  canonicalGraphBuilderAuthoringStringify,
  hashCanonicalGraphBuilderAuthoringValue,
  type GraphBuilderReadResult,
} from '../../domain/graphBuilder/index.js';
import type {
  GraphBuilderFullTranscriptItem,
  GraphBuilderPolicyTurn,
  GraphBuilderSessionLimits,
  GraphBuilderTranscriptItem,
} from './sessionController.js';
import type { VirtualGraphPolicyWorkspaceContext } from './virtualGraphWorkspace.js';

type Window = { path: string; start: number; end: number };

// Read results are parsed as portable JSON before entering the transcript.
// An unchanged document can survive another graph's edit, but never a digest change.
function documentWindow(
  result: GraphBuilderReadResult,
  workspace: VirtualGraphPolicyWorkspaceContext,
): Window | undefined {
  if (result.status !== 'ok') return;
  const data = result.payload;
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.path !== 'string') return;
  const { path, graphId, startOffset: start, endOffset: end, contents, totalLength, digest, draftRevision } = data;
  const doc = workspace.documents.find((d) => d.path === path);
  if (
    !doc ||
    doc.graphId !== graphId ||
    doc.access === 'interface-only' ||
    typeof digest !== 'string' ||
    digest !== doc.digest ||
    draftRevision !== result.observedDraftRevision ||
    typeof totalLength !== 'number' ||
    totalLength !== doc.totalLength ||
    typeof start !== 'number' ||
    typeof end !== 'number' ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end > totalLength ||
    typeof contents !== 'string' ||
    contents.length !== end - start
  )
    return;
  return { path, start, end };
}

// A provider request is stateless. Only bodies still present after compaction
// authorize replacement. A summary or a digest cannot supply missing text.
export function canReplaceDocument(turn: GraphBuilderPolicyTurn, path: string): boolean {
  const { workspace, transcript, contextResults } = turn;
  const doc = workspace.documents.find((d) => d.path === path);
  if (!doc || doc.digest === undefined || doc.totalLength === undefined) return false;
  const inline = workspace.activeDocument;
  let covered =
    inline.path === path &&
    inline.digest === doc.digest &&
    inline.totalLength === doc.totalLength &&
    inline.startOffset === 0 &&
    inline.content.length === inline.endOffset
      ? inline.endOffset
      : 0;
  if (covered === doc.totalLength) return true;
  const reads = transcript.flatMap((item) => (item.type === 'read-result' ? [item.result] : [])).concat(contextResults);
  const windows = reads.map((result) => documentWindow(result, workspace)).filter((w): w is Window => w?.path === path);
  for (const { start, end } of windows.sort((a, b) => a.start - b.start)) {
    if (start > covered) return false;
    covered = Math.max(covered, end);
  }
  return covered === doc.totalLength;
}

// Fit the actual request once the latest workspace and diagnostics are known.
// A read belongs to contextResults on its first turn and to history thereafter.
export function preparePolicyTurn(
  base: Omit<GraphBuilderPolicyTurn, 'transcript' | 'contextResults' | 'contextMode'>,
  history: readonly GraphBuilderTranscriptItem[],
  results: GraphBuilderReadResult[],
  { maxTranscriptBytes, maxPolicyTurnBytes }: GraphBuilderSessionLimits,
): GraphBuilderPolicyTurn | undefined {
  const transcript = history.map((item) => {
    // Catalog results and dynamic ports can depend on any graph.
    if (
      item.type !== 'read-result' ||
      item.draftRevision === base.draftRevision ||
      documentWindow(item.result, base.workspace)
    )
      return item;
    return compactTranscriptItem(item);
  });
  const turn: GraphBuilderPolicyTurn = {
    ...base,
    transcript,
    contextResults: results,
    contextMode: transcript.some((item) => item.type === 'compacted') ? 'compacted' : 'full',
  };

  // Replacing an array element only changes that element's encoded byte count.
  // Preserve user messages and a digest for every older operation. Prefer fresh
  // reads over old bodies, then keep complete results in request order.
  let historyBytes = portableByteLength(transcript);
  // Count the transcript only once, replacing the empty array's two brackets.
  let bytes = portableByteLength({ ...turn, transcript: [] }) + historyBytes - 2;
  for (const [i, item] of transcript.entries()) {
    if (historyBytes <= maxTranscriptBytes && bytes <= maxPolicyTurnBytes) break;
    if (item.type === 'compacted') continue;
    const summary = compactTranscriptItem(item);
    if (summary.type !== 'compacted') continue;
    const saved = portableByteLength(item) - portableByteLength(summary);
    if (saved <= 0) continue;
    if (turn.contextMode === 'full') {
      bytes += 'compacted'.length - 'full'.length;
      turn.contextMode = 'compacted';
    }
    transcript[i] = summary;
    historyBytes -= saved;
    bytes -= saved;
  }
  if (historyBytes > maxTranscriptBytes) return;
  if (bytes > maxPolicyTurnBytes) {
    turn.contextResults = [...results];
    const savings = results.map((result, i) => {
      const failure = readResultBudgetFailure(result);
      const saved = portableByteLength(result) - portableByteLength(failure);
      if (saved <= 0) return 0;
      turn.contextResults[i] = failure;
      bytes -= saved;
      return saved;
    });
    if (bytes > maxPolicyTurnBytes) return;
    for (const [i, saved] of savings.entries()) {
      if (saved && bytes + saved <= maxPolicyTurnBytes) {
        turn.contextResults[i] = results[i]!;
        bytes += saved;
      }
    }
  }
  return { ...turn, transcript: cloneDeep(transcript) };
}

function readResultBudgetFailure(result: GraphBuilderReadResult): GraphBuilderReadResult {
  return {
    requestId: result.requestId,
    requestIndex: result.requestIndex,
    observedDraftRevision: result.observedDraftRevision,
    status: 'failed',
    error: {
      code: 'read-result-budget-exceeded',
      message: 'This result did not fit the aggregate Graph Builder context budget. Request fewer or narrower reads.',
    },
  };
}

export function compactTranscriptItem(item: GraphBuilderTranscriptItem): GraphBuilderTranscriptItem {
  if (
    item.type === 'compacted' ||
    item.type === 'clarification-answer' ||
    item.type === 'refinement' ||
    (item.type === 'decision' && item.decision.type === 'clarify')
  ) {
    return cloneDeep(item);
  }
  return {
    type: 'compacted',
    originalType: item.type,
    ...(item.type === 'patch-result' ? { patchId: item.result.patchId } : {}),
    turnId: item.turnId,
    draftRevision: item.draftRevision,
    digest: hashCanonicalGraphBuilderAuthoringValue(item),
    summary: transcriptItemSummary(item),
  };
}

function transcriptItemSummary(item: GraphBuilderFullTranscriptItem): string {
  switch (item.type) {
    case 'decision':
      if (item.decision.type === 'request-context') {
        return `Decision requested ${item.decision.requests.length} context reads.`;
      }
      if (item.decision.type === 'compose') {
        return (
          'Compose targets: ' +
          item.decision.graphs
            .map((g) => g.target + (g.name ? ' (' + g.name + ')' : ''))
            .join(', ')
            .slice(0, 512)
        );
      }
      if (item.decision.type === 'apply-patch') {
        return `Decision proposed a virtual-document patch for revision ${item.decision.baseRevision.toString(10)}.`;
      }
      if (item.decision.type === 'replace-document') {
        return `Decision proposed replacing ${item.decision.path} at revision ${item.decision.baseRevision.toString(10)}.`;
      }
      return `Decision type: ${item.decision.type}.`;
    case 'read-result':
      return `Read ${item.result.requestId} completed with ${item.result.status}.`;
    case 'patch-result': {
      const result = item.result.disposition === 'replayed' ? item.result.original : item.result;
      return `Patch ${item.result.patchId} completed with ${result.disposition}.`;
    }
    case 'refinement':
    case 'clarification-answer':
      return 'User response retained in full.';
  }
}

export function portableByteLength(value: unknown): number {
  // Aggregate transcripts and parallel read batches may temporarily exceed the
  // per-envelope portable limit before compaction. Measure those data-only
  // candidates with the larger authoring serializer, then enforce the much
  // tighter session limit at each caller.
  return new TextEncoder().encode(canonicalGraphBuilderAuthoringStringify(value)).byteLength;
}
