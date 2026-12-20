import { nanoid } from 'nanoid/non-secure';
import type { ChartNode, NodeId, NodeOutputDefinition, PortId } from '../NodeBase.js';
import { NodeImpl, type NodeUIData } from '../NodeImpl.js';
import { nodeDefinition } from '../NodeDefinition.js';
import type { Inputs, Outputs } from '../GraphProcessor.js';
import type { InternalProcessContext } from '../ProcessContext.js';
import type { EditorDefinition } from '../EditorDefinition.js';
import { extractInterpolationVariables, getInterpolationGlobalValues } from '../../utils/interpolation.js';
import { createInterpolationInputDefinition } from '../interpolationInputDefinition.js';
import { interpolateJsonTemplate, jsonTemplatePreview } from './ObjectNode.js';
import { createExcludedNodeOutputs } from '../NodeExclusionPolicy.js';
import { isAbortError } from '../../utils/errors.js';
import { addWarning } from '../../utils/outputs.js';

export type QueryWorkflowEventsNode = ChartNode<
  'queryWorkflowEvents',
  { query: string; useQueryInput?: boolean; catchQueryFailures?: boolean }
>;

const maxEvents = 10000;
// A server page holds at most 4 MiB. Stop before requesting another full page.
const pageThreshold = 12 * 1024 * 1024;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function queryFailureMessage(error: unknown, page: number): string {
  const where = page ? ` on page ${page}` : '';
  const discarded = page > 1 ? ' Earlier pages were discarded. Restart the query.' : '';
  let reason = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (error instanceof SyntaxError) {
    // JSON.parse errors can include the interpolated query or the server response.
    const location = reason.match(/line \d+ column \d+|position \d+/)?.[0];
    reason = page
      ? 'Rivet Server returned invalid JSON. Check the server connection.'
      : `Invalid query JSON${location ? ' at ' + location : ''}. Check quotes, commas and template variables.`;
  } else if (error instanceof Error && error.name === 'TimeoutError') {
    reason = 'The request timed out. Try a shorter time range or more specific filters.';
  } else if (reason === 'fetch failed' || reason === 'Failed to fetch') {
    reason = 'Could not reach Rivet Server. Check the connection and try again.';
  }
  return `Workflow event query failed${where}. ${reason.trim() || 'Check the query and Rivet Server availability.'}${discarded}`;
}

export class QueryWorkflowEventsNodeImpl extends NodeImpl<QueryWorkflowEventsNode> {
  static create(): QueryWorkflowEventsNode {
    return {
      id: nanoid() as NodeId,
      type: 'queryWorkflowEvents',
      title: 'Query workflow events',
      visualData: { x: 0, y: 0, width: 260 },
      data: { query: JSON.stringify({ last: { amount: 24, unit: 'hours' } }, null, 2), catchQueryFailures: false },
    };
  }

  getInputDefinitions() {
    return this.data.useQueryInput
      ? [{ id: 'query' as PortId, title: 'Query', dataType: 'object' as const, required: true }]
      : extractInterpolationVariables(this.data.query).map((interpolationName) =>
          createInterpolationInputDefinition({ interpolationName, dataType: 'any', required: true }),
        );
  }

  getOutputDefinitions(): NodeOutputDefinition[] {
    const outputs: NodeOutputDefinition[] = [
      { id: 'events' as PortId, title: 'Events', dataType: 'object[]' },
      { id: 'hasMore' as PortId, title: 'Has more', dataType: 'boolean' },
      { id: 'nextQuery' as PortId, title: 'Next query', dataType: 'object' },
    ];
    if (this.data.catchQueryFailures) outputs.push({ id: 'error' as PortId, title: 'Error', dataType: 'string' });
    return outputs;
  }

  getEditors(): EditorDefinition<QueryWorkflowEventsNode>[] {
    return [
      { type: 'custom', customEditorId: 'WorkflowEventFilters', label: '', hideIf: (data) => !!data.useQueryInput },
      {
        type: 'code',
        dataKey: 'query',
        label: 'Query',
        language: 'json',
        interpolationSyntax: 'json-template',
        enableFolding: true,
        height: 260,
        useInputToggleDataKey: 'useQueryInput',
        postEditorHelperMessage:
          'Use "{{eventName}}" for text or {{amount}} for a number. Each variable creates an input port. Only pass trusted queries.',
      },
      {
        type: 'group',
        label: 'Error behavior',
        editors: [
          {
            type: 'toggle',
            label: 'Catch all query failures',
            dataKey: 'catchQueryFailures',
            helperMessage:
              'On failure, send a message to Error and skip the result outputs. Cancelling the run still stops it.',
          },
        ],
      },
    ];
  }

  getBody() {
    if (this.data.useQueryInput) return 'Query from input\nRivet Server only';
    return { type: 'colorized' as const, language: 'json', text: jsonTemplatePreview(this.data.query) };
  }

  static getUIData(): NodeUIData {
    return {
      contextMenuTitle: 'Query workflow events',
      infoBoxTitle: 'Query workflow events',
      group: ['Debug'],
      infoBoxBody:
        'Returns matching Rivet Server events as an object array, newest first. Use Next query when more events remain. Requires Node execution.',
    };
  }

  async process(inputs: Inputs, context: InternalProcessContext): Promise<Outputs> {
    const { signal, workflowEventReader } = context;
    signal.throwIfAborted();
    let page = 0;
    try {
      if (context.executor === 'browser' || !workflowEventReader)
        throw new Error('Query workflow events requires the Rivet Server Node executor.');
      const query: unknown = this.data.useQueryInput
        ? inputs['query' as PortId]?.value
        : JSON.parse(
            interpolateJsonTemplate(
              this.data.query,
              inputs,
              context.graphInputNodeValues,
              context.contextValues,
              getInterpolationGlobalValues(this.data.query, context.getGlobal),
              undefined,
              true,
            ),
          );
      if (!isObject(query)) throw new Error('Provide a workflow event query object.');
      const limit = 'limit' in query ? query.limit : maxEvents;
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > maxEvents)
        throw new Error('Use a whole number from 1 to 10000 for limit.');
      const events: Record<string, unknown>[] = [];
      let bytes = 0;
      let next: Record<string, unknown> | null = query;
      const encoder = new TextEncoder();
      do {
        const size = Math.min(100, limit - events.length);
        page++;
        const result = await workflowEventReader({ ...next, limit: size }, signal);
        signal.throwIfAborted();
        const { rows, nextQuery } = result ?? {};
        if (!Array.isArray(rows) || rows.length > size || !rows.every(isObject))
          throw new Error(
            'Invalid workflow event page. Expected an array of event objects within the requested limit.',
          );
        if (nextQuery !== null) {
          const cursor = nextQuery?.cursor;
          if (!rows.length || typeof cursor !== 'string' || !cursor || cursor === next.cursor)
            throw new Error('Invalid workflow event page. Expected a new cursor.');
        }
        events.push(...rows);
        next = nextQuery;
        if (next) bytes += encoder.encode(JSON.stringify(rows)).length;
      } while (next && events.length < limit && bytes < pageThreshold);

      const outputs: Outputs = {
        ['events' as PortId]: { type: 'object[]', value: events },
        ['hasMore' as PortId]: { type: 'boolean', value: !!next },
        ['nextQuery' as PortId]: next
          ? { type: 'object', value: { ...next, limit } }
          : { type: 'control-flow-excluded', value: undefined },
      };
      if (this.data.catchQueryFailures)
        outputs['error' as PortId] = { type: 'control-flow-excluded', value: undefined };
      if (next) addWarning(outputs, 'More events match. Use Next query to continue from the last event.');
      return outputs;
    } catch (error) {
      if (isAbortError(error, signal)) throw error;
      const message = queryFailureMessage(error, page);
      if (!this.data.catchQueryFailures) throw new Error(message);
      return {
        ...createExcludedNodeOutputs(this.chartNode, this.getOutputDefinitions()),
        ['error' as PortId]: { type: 'string', value: message },
      };
    }
  }
}

export const queryWorkflowEventsNode = nodeDefinition(QueryWorkflowEventsNodeImpl, 'Query workflow events');
