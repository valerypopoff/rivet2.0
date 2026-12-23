import type { GraphId } from '@valerypopoff/rivet2-core';
import { cloneDeep } from 'lodash-es';
import {
  hashCanonicalGraphBuilderAuthoringValue,
  type GraphBuilderReadRequest,
  type GraphBuilderReadResult,
  type GraphDiagnostic,
} from '../../domain/graphBuilder/index.js';
import { isImpactDiagnostic } from './impactReview.js';
import type { GraphBuilderSessionControllerOptions } from './sessionController.js';

// Keep local caller review separate from the information sent on any
// later refinement, get-diagnostics request or repair.
export function policyDiagnostics(
  diagnostics: GraphDiagnostic[],
  kernel: Pick<GraphBuilderSessionControllerOptions['kernel'], 'access'>,
): GraphDiagnostic[] {
  const visible: GraphDiagnostic[] = [];
  let blocked = false;
  for (const issue of diagnostics) {
    // Human review findings must not crowd repair instructions out of a policy turn.
    if (isImpactDiagnostic(issue)) continue;
    if (issue.graphId && kernel.access(issue.graphId as GraphId) === 'interface-only') {
      if (issue.severity === 'error') blocked = true;
    } else visible.push(issue);
  }
  if (blocked) {
    visible.push({
      diagnosticKey: 'restricted-caller',
      ruleId: 'restricted-caller',
      rulesVersion: '1',
      severity: 'error',
      verification: 'unverified',
      message:
        'A workflow outside the readable scope failed verification. Check the shared behavior and interface or request wider context.',
    });
  }
  return cloneDeep(visible);
}

// Track retries independently of the private draft and its undo checkpoints.
export class SessionProgress {
  repairs = 0;
  consecutiveRepairs = 0;
  #lastVerificationFailure?: string;
  #sameFailureCount = 0;
  #reads: string[] = [];

  resetReads() {
    this.#reads = [];
  }
  acceptedEdit() {
    this.consecutiveRepairs = 0;
  }
  reviewed() {
    // A new user request starts a new repair streak, even after cancellation.
    // Actual usage and total repairs remain charged to the session.
    this.consecutiveRepairs = 0;
    this.#lastVerificationFailure = undefined;
    this.#sameFailureCount = 0;
  }
  recordRepair(limit: number) {
    this.repairs++;
    return ++this.consecutiveRepairs <= limit;
  }
  verificationStalled(diagnostics: GraphDiagnostic[]) {
    // A cosmetic patch resets the consecutive patch budget, but it does not
    // demonstrate progress on a repeatedly failing final check.
    const signature = JSON.stringify(
      diagnostics
        .filter((d) => d.severity === 'error')
        .map((d) => d.diagnosticKey)
        .sort(),
    );
    this.#sameFailureCount = signature === this.#lastVerificationFailure ? this.#sameFailureCount + 1 : 1;
    this.#lastVerificationFailure = signature;

    return this.#sameFailureCount >= 3;
  }
  readsStalled(requests: GraphBuilderReadRequest[], results: GraphBuilderReadResult[]) {
    const reads = this.#reads;
    // Ignore per-turn correlation IDs. A different result or pagination
    // cursor is progress, even if the model keeps using the same tool.
    const signature = hashCanonicalGraphBuilderAuthoringValue({
      requests,
      results: results.map(({ requestId, ...result }) => result),
    });
    reads.push(signature);
    if (reads.length > 6) reads.shift();

    return repeatsReadPattern(reads, 3);
  }
  turnDiagnostics(diagnostics: GraphDiagnostic[], rulesVersion: string): GraphDiagnostic[] {
    const visible = diagnostics.sort((a, b) => diagnosticPriority(a) - diagnosticPriority(b)).slice(-8);
    if (repeatsReadPattern(this.#reads, 2)) {
      return [
        ...visible.slice(-7),
        {
          diagnosticKey: 'repeated-read',
          ruleId: 'repeated-read',
          rulesVersion,
          severity: 'warning',
          verification: 'verified',
          message:
            'These requests returned the same information twice. Use the available context, request a different page or clarify what is missing.',
        },
      ];
    }

    return visible;
  }
}

// Detect A-A-A and A-B-A-B-A-B. Nudge once after the second occurrence.
function repeatsReadPattern(reads: string[], count: 2 | 3) {
  return [1, 2].some((size) => {
    const recent = reads.slice(-size * count);
    return recent.length === size * count && recent.every((entry, index) => entry === recent[index % size]);
  });
}

function diagnosticPriority(diagnostic: GraphDiagnostic) {
  if (diagnostic.severity === 'error') return 2;
  return diagnostic.ruleId.startsWith('design-') ? 1 : 0;
}
