import type {
  ConditionTree,
  WorkflowEventField,
  WorkflowEventRule,
  WorkflowEventFilter,
} from '@valerypopoff/rivet-studio-server-shared/workflow-events-types.js';
import { eventOperand } from './query-definition.js';

export type SqlParameter = (value: unknown) => string;

export function sqlParameters() {
  const values: unknown[] = [];
  const param: SqlParameter = (value) => {
    values.push(value);
    return '$' + values.length;
  };
  return { values, param };
}

export const eventMetadataColumns: Readonly<Record<string, string | undefined>> = {
  eventName: 'event_name',
  source: 'source',
  projectId: 'project_id',
  rootProjectId: 'root_project_id',
  operationId: 'operation_id',
};

export function sqlEventField(f: WorkflowEventField, param: SqlParameter, alias = ''): string {
  const c = (name: string) => (alias ? alias + '.' + name : name);
  return f.kind === 'data'
    ? `(${c('payload')} #> ${param(f.path)}::text[])`
    : f.name === 'runResult'
      ? `COALESCE(to_jsonb(${c('__run_result')}),'null'::jsonb)`
      : f.name === 'runDurationMs'
        ? `COALESCE(to_jsonb(${c('__run_duration')}),'null'::jsonb)`
        : eventMetadataColumns[f.name]
          ? `to_jsonb(${c(eventMetadataColumns[f.name]!)})`
          : `(${c('metadata')} -> ${param(f.name)})`;
}
export function sqlEventComparison(
  x: string,
  op: WorkflowEventRule['operator'],
  value: WorkflowEventRule['value'],
  param: SqlParameter,
): string {
  const { kind, value: v } = eventOperand(op, value);
  if (kind === 'none') {
    return op === 'missing'
      ? `${x} IS NULL`
      : op === 'exists'
        ? `${x} IS NOT NULL`
        : op === 'isNull'
          ? `${x} = 'null'::jsonb`
          : `(${x} IS NOT NULL AND ${x} <> 'null'::jsonb)`;
  }
  if (kind === 'list') {
    return `(jsonb_typeof(${x}) = ${param(typeof v[0])} AND ${x} ${op === 'in' ? 'IN' : 'NOT IN'} (${v.map((item) => `${param(JSON.stringify(item))}::jsonb`).join(',')}))`;
  }
  if (kind === 'string') {
    const escaped = v.replace(/[\\%_]/g, '\\$&');
    const pattern = `${op === 'startsWith' ? '' : '%'}${escaped}${op === 'endsWith' ? '' : '%'}`;
    return `(jsonb_typeof(${x}) = 'string' AND (${x} #>> '{}') LIKE ${param(pattern)} ESCAPE '\\')`;
  }
  if (kind === 'number') {
    const operators = { gt: '>', gte: '>=', lt: '<', lte: '<=' };
    return `(CASE WHEN jsonb_typeof(${x}) = 'number' THEN (${x} #>> '{}')::numeric END ${operators[op as keyof typeof operators]} ${param(v)})`;
  }
  return `(jsonb_typeof(${x}) = ${param(typeof v)} AND ${x} ${op === 'eq' ? '=' : '<>'} ${param(JSON.stringify(v))}::jsonb)`;
}
export function sqlConditions<Rule extends object>(
  tree: ConditionTree<Rule>,
  predicate: (rule: Rule) => string,
): string {
  if (!('rules' in tree)) return predicate(tree);
  const join = tree.combinator === 'and' ? ' AND ' : ' OR ';
  return '(' + tree.rules.map((child) => sqlConditions(child, predicate)).join(join) + ')';
}

export function sqlFilter<F>(f: WorkflowEventFilter<F>, field: (f: F) => string, param: SqlParameter): string {
  return sqlConditions(f, (rule) => sqlEventComparison(field(rule.field), rule.operator, rule.value, param));
}
