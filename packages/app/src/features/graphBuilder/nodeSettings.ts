import type { ChartNode, GraphId } from '@valerypopoff/rivet2-core';
import type { GraphBuilderAuthoringProject } from '../../domain/graphBuilder/index.js';

type SettingIssue = { key: string; ruleId: string; message: string; existing: boolean };

function positiveInteger(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

// Shared by typed settings, document edits (including variants) and final validation.
// Only the scalar fields responsible for a finding determine whether it was already present.
export function nodeSettingIssues(
  node: Pick<ChartNode, 'type' | 'data'>,
  project: GraphBuilderAuthoringProject,
  previousData?: unknown,
  graphId?: GraphId,
): SettingIssue[] {
  const issues: SettingIssue[] = [];
  const data = (node.data ?? {}) as Record<string, unknown>;
  const before = previousData as Record<string, unknown> | undefined;
  const issue = (fields: string[], key: string, ruleId: string, message: string) => {
    const existing = !!before && fields.every((field) => before[field] === data[field]);
    issues.push({ key, ruleId, message, existing });
  };

  if (node.type === 'llmChatV2') {
    if (data.useToolCalling !== true && (data.autoContinueToolCalls === true || data.parallelToolCalls === true)) {
      issue(
        ['autoContinueToolCalls', 'parallelToolCalls', 'useToolCalling'],
        'tool-config:disabled',
        'tool-delegate-mismatch',
        'LLM Chat must enable tool calling before automatic continuation or parallel tool calls can be enabled.',
      );
    }
    // The runtime supplies a default for older projects without an explicit limit.
    if (data.maxToolRounds !== undefined && !positiveInteger(data.maxToolRounds)) {
      issue(
        ['autoContinueToolCalls', 'maxToolRounds'],
        'tool-config:round-limit',
        'tool-delegate-mismatch',
        'LLM Chat maxToolRounds must be a positive safe integer.',
      );
    }
  }

  if (node.type === 'loopUntil') {
    if (typeof data.targetGraph !== 'string' || !Object.hasOwn(project.graphs, data.targetGraph)) {
      issue(
        ['targetGraph'],
        'loop-config:target',
        'loop-target-graph',
        'Loop Until targetGraph must identify an existing graph in the captured project.',
      );
    } else if (data.targetGraph === graphId) {
      issue(
        ['targetGraph'],
        'loop-config:self-target',
        'loop-target-graph',
        'Loop Until cannot target the graph that contains it because that would recurse before its iteration limit can apply.',
      );
    }
    if (!positiveInteger(data.maxIterations)) {
      issue(
        ['maxIterations'],
        'loop-config:iteration-limit',
        'loop-iteration-limit',
        'Loop Until maxIterations must be a positive safe integer.',
      );
    }
    if (
      data.conditionType === 'inputEqual' &&
      (typeof data.inputToCheck !== 'string' ||
        !data.inputToCheck.trim() ||
        typeof data.targetValue !== 'string' ||
        !data.targetValue.length)
    ) {
      issue(
        ['conditionType', 'inputToCheck', 'targetValue'],
        'loop-config:input-equal',
        'loop-stop-condition',
        'Loop Until inputEqual requires a target output name in inputToCheck and a nonempty targetValue.',
      );
    }
  }
  return issues;
}
