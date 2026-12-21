import equal from 'fast-deep-equal';
import {
  eventBucketUnits,
  eventPeriodUnits,
  isEventVariableRef,
  type EventLookback,
  type TypedField,
  visitEventRules,
  type WorkflowEventQuery,
} from '../../studio-server-shared/workflow-events-types';
import {
  buildWorkflowEventQuery,
  restoreWorkflowEventDraft,
  type WorkflowEventQueryDraft,
} from './workflowEventsQuery';
import { encodeEventField, eventScalarType, workflowEventFields } from './workflowEventFields';
import { initialWorkflowEventRange } from './workflowEventRanges';

export type NodeQueryDraft = WorkflowEventQueryDraft & { limit?: number; includeRunMetadata?: boolean };

export function buildNodeQuery(draft: NodeQueryDraft, fields: ReturnType<typeof workflowEventFields>) {
  const { source, projectId, last, limit, includeRunMetadata } = draft;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 10000))
    throw new Error('Enter a limit from 1 to 10,000.');
  if ((source && !source.trim()) || (projectId && !projectId.trim()))
    throw new Error('Enter a source or project ID, or clear the field.');
  const { from, to, ...query } = buildWorkflowEventQuery(
    { ...draft, source: '', projectId: '' },
    new Map(fields.map((field) => [field.name, field.type])),
  );
  return {
    ...query,
    ...(last ? { last } : { from, to }),
    ...(source && { source }),
    ...(projectId && { projectId }),
    ...(includeRunMetadata && { includeRunMetadata }),
    ...(limit !== undefined && { limit }),
  };
}

// Infer field types from the JSON itself. Never replace a template, continuation or
// unsupported condition with a broader query just because it cannot be edited visually.
export function restoreNodeQuery(text: string) {
  const input = JSON.parse(text) as Partial<WorkflowEventQuery> & {
    source?: string;
    projectId?: string;
    last?: EventLookback;
  };
  const { source = '', projectId = '', last, limit, includeRunMetadata, timeBucket, eventName, filter } = input;
  if (
    typeof source !== 'string' ||
    typeof projectId !== 'string' ||
    typeof (eventName ?? '') !== 'string' ||
    (last && !eventPeriodUnits.includes(last.unit)) ||
    (timeBucket && !eventBucketUnits.includes(timeBucket.unit)) ||
    (includeRunMetadata !== undefined && typeof includeRunMetadata !== 'boolean')
  )
    throw new Error('Unsupported query settings.');
  const types = new Map<string, TypedField>();
  visitEventRules(filter, (rule) => {
    if (isEventVariableRef(rule.value)) throw new Error('Use literal filter values in Query workflow events.');
    if (rule.field.kind !== 'data') return;
    const key = encodeEventField(rule.field);
    const value = Array.isArray(rule.value) ? rule.value[0] : rule.value;
    if (value !== undefined || !types.has(key))
      types.set(key, { field: rule.field, type: eventScalarType(typeof value) });
  });
  const bounds = last ? initialWorkflowEventRange() : { from: input.from!, to: input.to! };
  const fields = [...types.values()];
  const draft = restoreWorkflowEventDraft({
    query: { mode: 'events', ...bounds, eventName, timeBucket, filter },
    source,
    projectId,
  });
  const restored = { ...draft, last, limit, includeRunMetadata };
  const expected = { mode: 'events', ...input };
  if (filter && !('rules' in filter)) expected.filter = { combinator: 'and', rules: [filter] };
  if (includeRunMetadata === false) delete expected.includeRunMetadata;
  if (!equal(buildNodeQuery(restored, workflowEventFields(fields)), expected))
    throw new Error('This query needs the JSON editor.');
  return { draft: restored, fields };
}
