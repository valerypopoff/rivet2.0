import { nanoid } from 'nanoid/non-secure';
import type { ChartNode, NodeId, PortId } from '../NodeBase.js';
import { NodeImpl, type NodeUIData } from '../NodeImpl.js';
import { nodeDefinition } from '../NodeDefinition.js';
import type { Inputs, Outputs } from '../GraphProcessor.js';
import type { InternalProcessContext } from '../ProcessContext.js';
import type { EditorDefinition } from '../EditorDefinition.js';
import {
  validateWorkflowEventResult,
  workflowEventFailure,
  workflowEventOperationId,
  type WorkflowEventResult,
} from '../WorkflowEvents.js';
import { addWarning } from '../../utils/outputs.js';

export type RecordWorkflowEventNode = ChartNode<
  'recordWorkflowEvent',
  { eventName: string; useEventNameInput?: boolean }
>;

export class RecordWorkflowEventNodeImpl extends NodeImpl<RecordWorkflowEventNode> {
  static create(): RecordWorkflowEventNode {
    return {
      id: nanoid() as NodeId,
      type: 'recordWorkflowEvent',
      title: 'Record workflow event',
      visualData: { x: 0, y: 0, width: 230 },
      data: { eventName: 'workflow_event' },
    };
  }
  getInputDefinitions() {
    return [
      ...(this.data.useEventNameInput
        ? [{ id: 'event-name' as PortId, title: 'Event name', dataType: 'string' as const }]
        : []),
      { id: 'data' as PortId, title: 'Data', dataType: 'object' as const },
    ];
  }
  getOutputDefinitions() {
    return [
      { id: 'recorded' as PortId, title: 'Recorded', dataType: 'boolean' as const },
      { id: 'result' as PortId, title: 'Result', dataType: 'object' as const },
    ];
  }
  getEditors(): EditorDefinition<RecordWorkflowEventNode>[] {
    return [
      {
        type: 'string',
        dataKey: 'eventName',
        label: 'Event name',
        useInputToggleDataKey: 'useEventNameInput',
        includeInGraphSearch: true,
      },
    ];
  }
  getBody() {
    return this.data.useEventNameInput
      ? 'Event name from input\nRivet Server only'
      : `${this.data.eventName}\nRivet Server only`;
  }
  static getUIData(): NodeUIData {
    return {
      contextMenuTitle: 'Record workflow event',
      infoBoxTitle: 'Record workflow event',
      group: ['Debug'],
      infoBoxBody:
        'Appends structured JSON to Rivet Server workflow events. Logging failures return recorded=false and do not stop the workflow. Browser execution is unsupported.',
    };
  }
  async process(inputs: Inputs, context: InternalProcessContext): Promise<Outputs> {
    context.signal.throwIfAborted();
    const execution = context.execution;
    let result: WorkflowEventResult = workflowEventFailure(
      null,
      'unsupported-executor',
      'Record workflow event requires the Rivet Server Node executor.',
    );
    if (context.executor !== 'browser' && context.workflowEventSink) {
      const rootProjectId = context.workflowEventRootProjectId ?? context.project.metadata.id;
      const resolved = context.subgraphTarget?.project === context.project ? context.subgraphTarget : undefined;
      const metadata = {
        rootRunId: execution.rootRunId,
        graphRunId: execution.graphRunId,
        processId: context.processId,
        splitIndex: context.splitIndex ?? 0,
        rootProjectId,
        projectId: context.project.metadata.id,
        graphId: execution.graphId,
        nodeId: this.chartNode.id,
        projectName: context.project.metadata.title,
        graphName: context.project.graphs[execution.graphId]?.metadata?.name ?? '',
        nodeName: this.chartNode.title,
        projectPath: resolved
          ? resolved.sourceProjectPath ?? null
          : context.project.metadata.id === rootProjectId
            ? context.projectPath ?? null
            : null,
        projectRevision: resolved?.revisionKey ?? null,
        correlationId: context.llmProfileHealthExecutionCorrelationId ?? null,
      };
      try {
        result = validateWorkflowEventResult(
          await context.workflowEventSink.append(
            this.data.useEventNameInput ? inputs['event-name' as PortId]?.value : this.data.eventName,
            inputs['data' as PortId]?.value,
            metadata,
            context.signal,
          ),
          workflowEventOperationId(metadata),
        );
      } catch {
        context.signal.throwIfAborted();
        result = workflowEventFailure(
          workflowEventOperationId(metadata),
          'unavailable',
          'Event write was not confirmed.',
          'unknown',
        );
      }
    }
    const outputs: Outputs = {
      ['recorded' as PortId]: { type: 'boolean', value: result.error === null },
      ['result' as PortId]: { type: 'object', value: result },
    };
    if (result.error) addWarning(outputs, `Event not confirmed: ${result.error.message}`);
    return outputs;
  }
}
export const recordWorkflowEventNode = nodeDefinition(RecordWorkflowEventNodeImpl, 'Record workflow event');
