import { deserializeProject } from '@valerypopoff/rivet2-core/serialization';
import {
  inspectNodePrefabInstance,
  listProjectBundleCalls,
  type Project,
} from '@valerypopoff/rivet2-core/project-references';
import type { WorkflowReferenceIssue } from '@valerypopoff/rivet-studio-server-shared/workflow-types.js';
import { summarizeProjectReferences } from './project-reference-summary.js';
import { REFERENCE_RECOVERY_LIMITS as limits } from './reference-recovery-limits.js';

export type ReferenceInspection = {
  canonical: string | null;
  targets: string[];
  complete: boolean;
  issues: WorkflowReferenceIssue[];
  truncated: boolean;
};
const text = (value: unknown) =>
  typeof value === 'string' ? value.replace(/[\u0000\uD800-\uDFFF]/gu, '\ufffd').slice(0, 256) : undefined;
const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && !/[\u0000\uD800-\uDFFF]/u.test(value);
export function referenceInspectionFailure(code: WorkflowReferenceIssue['code']): ReferenceInspection {
  return { canonical: null, targets: [], complete: false, issues: [{ code, component: 'artifact' }], truncated: false };
}

/** Pure authoring analysis. No graph execution, target downloads or policy decisions. */
export function inspectReferenceProject(project: Project, expectedProjectId: string): ReferenceInspection {
  if (project.metadata?.id !== expectedProjectId) return referenceInspectionFailure('identity-mismatch');
  const summary = summarizeProjectReferences(project);
  const covered = summary.state === 'complete' && summary.projectTargets !== null;
  const canonical = covered ? JSON.stringify(summary) : null;
  const result: ReferenceInspection = { canonical, targets: [], complete: covered, issues: [], truncated: false };
  const targets = new Set<string>();
  const add = (id: unknown) => {
    if (!validId(id)) throw new Error('Invalid target');
    if (id.length > 256) {
      result.truncated = true;
      return;
    }
    if (targets.has(id)) return;
    if (targets.size >= limits.targetsPerSource) {
      result.truncated = true;
      return;
    }
    targets.add(id);
  };
  const issue = (value: WorkflowReferenceIssue) => {
    if (result.issues.length < limits.issuesPerSource) result.issues.push(value);
    else result.truncated = true;
  };
  if (covered) {
    try {
      for (const target of summary.projectTargets!) add(target.projectId);
    } catch {
      return referenceInspectionFailure('invalid-target');
    }
  } else {
    for (const [graphId, graph] of Object.entries(project.graphs ?? {})) {
      for (const node of graph.nodes) {
        try {
          const single: Project = { ...project, references: [], graphs: { [graphId]: { ...graph, nodes: [node] } } };
          for (const call of listProjectBundleCalls(single)) add(call.projectId);
        } catch {
          const library = inspectNodePrefabInstance(project, node);
          issue({
            code: library?.code ?? 'invalid-target',
            component: 'project-targets',
            graphId: text(graphId),
            graphName: text(graph.metadata?.name),
            nodeId: text(node.id),
            nodeTitle: text(node.title),
          });
        }
      }
    }
    for (const reference of project.references ?? []) {
      try {
        add(reference.id);
      } catch {
        issue({ code: 'invalid-target', component: 'project-targets' });
      }
    }
    if (!result.issues.length) issue({ code: 'incomplete-summary', component: 'project-targets' });
  }
  result.targets = [...targets];
  if (canonical && Buffer.byteLength(canonical) > limits.summaryBytes) {
    result.canonical = null;
    issue({ code: 'output-limit', component: 'metadata' });
  }
  // Truncation affects advisory display, not a separately valid canonical summary.
  if (result.truncated) result.complete = false;
  return result;
}
export function inspectReferenceContents(contents: string, expectedProjectId: string): ReferenceInspection {
  try {
    const [project] = deserializeProject(contents, null, { logErrors: false });
    return inspectReferenceProject(project, expectedProjectId);
  } catch {
    return referenceInspectionFailure('invalid-artifact');
  }
}
