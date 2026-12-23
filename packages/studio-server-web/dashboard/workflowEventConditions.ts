import type { RuleGroupType, RuleType } from 'react-querybuilder';
import type { CombineRef } from '../../studio-server-shared/workflow-events-combine';
import {
  eventOperatorInputs,
  isEventVariableRef,
  type ScalarType,
  eventComparisonInputs,
  validRunResultCondition,
  maxHistoryDays,
  type ConditionTree,
  type DistinctHistory,
  type DistinctValueRule,
  type ValueComparison,
  type WorkflowEventField,
  type WorkflowEventFilter,
  type WorkflowEventRule,
} from '../../studio-server-shared/workflow-events-types';
import { decodeEventField, eventFieldType } from './workflowEventFields';

// Query Builder names are UI state. Codes are the saved and wire representation.
type OperatorCode = WorkflowEventRule['operator'];
const operatorLabels: Record<OperatorCode, [name: string, label: string]> = {
  eq: ['=', 'equals'],
  neq: ['!=', 'does not equal'],
  in: ['in', 'is one of'],
  notIn: ['notIn', 'is not one of'],
  gt: ['>', 'greater than'],
  gte: ['>=', 'at least'],
  lt: ['<', 'less than'],
  lte: ['<=', 'at most'],
  contains: ['contains', 'contains'],
  startsWith: ['beginsWith', 'starts with'],
  endsWith: ['endsWith', 'ends with'],
  missing: ['missing', 'is missing'],
  exists: ['exists', 'exists'],
  isNull: ['null', 'is null'],
  notNull: ['notNull', 'is not null'],
};

export const conditionOperators = (Object.keys(operatorLabels) as OperatorCode[]).map((code) => {
  const [name, label] = operatorLabels[code];
  return { name, label, code, input: eventOperatorInputs[code] };
});

export function supportsEventOperator(op: (typeof conditionOperators)[number], type?: string) {
  return (op.input !== 'number' && op.input !== 'string') || op.input === type;
}

// Switching a scalar to a list preserves it as one item. Only parse separators typed in the list editor.
export function eventListValues(value: unknown): unknown[] {
  if (value === '' || value == null) return [];
  return Array.isArray(value) ? value : [value];
}

export function eventFilterListText(value: unknown): string {
  return eventListValues(value)
    .map(String)
    .map((line) => (!line || line !== line.trim() || /[,"\r\n]/.test(line) ? JSON.stringify(line) : line))
    .join('\n');
}

export function parseEventFilterList(text: string, trimEntries = false): string[] {
  return text.split(/\r\n?|\n/).flatMap((line) => {
    if (line.startsWith('"') && line.endsWith('"')) {
      try {
        return [JSON.parse(line) as string];
      } catch {
        // Keep partially typed quotes editable.
      }
    }
    const entries = line.split(',').filter((item) => item.trim());
    return trimEntries ? entries.map((item) => item.trim()) : entries;
  });
}

// Include unfinished conditions so discovery cannot silently change their value types.
export function conditionFields(filters: RuleGroupType) {
  const names = new Set<string>();
  const visit = (group: RuleGroupType) => {
    for (const item of group.rules) {
      if ('rules' in item) visit(item as RuleGroupType);
      else names.add(item.field);
    }
  };
  visit(filters);
  return names;
}

export function toEventFilter(
  group: RuleGroupType,
  fieldTypes: ReadonlyMap<string, string>,
): WorkflowEventFilter | undefined {
  return toTypedEventFilter(group, fieldTypes, decodeEventField);
}
export function toTypedEventFilter<F extends WorkflowEventField | CombineRef>(
  group: RuleGroupType,
  fieldTypes: ReadonlyMap<string, string>,
  decode: (name: string) => F,
): WorkflowEventFilter<F> | undefined {
  return toConditions<WorkflowEventRule<F>>(group, (rule) => {
    const op = conditionOperator(rule);
    const field = decode(rule.field);
    if (op.input === 'none') return { field, operator: op.code };
    return { field, ...comparison(rule, field, fieldTypes.get(rule.field), op) };
  });
}

function conditionOperator(rule: RuleType) {
  const op = conditionOperators.find(({ name }) => name === rule.operator);
  if (!op || rule.field === '~' || (rule.valueSource && rule.valueSource !== 'value'))
    throw new Error('Complete or remove the unfinished filter.');
  return op;
}

function isComparison(code: OperatorCode): code is ValueComparison['operator'] {
  return Object.hasOwn(eventComparisonInputs, code);
}

function comparison(
  rule: RuleType,
  ref: WorkflowEventField | CombineRef,
  hint?: string,
  op = conditionOperator(rule),
): ValueComparison {
  const field = 'alias' in ref ? ref.field : ref;
  const type = eventFieldType(field, hint);
  const operator = op.code;
  if (!isComparison(operator) || !supportsEventOperator(op, type))
    throw new Error('Choose an operator compatible with the field type.');
  const value = isEventVariableRef(rule.value) ? rule.value : parseEventLiteral(rule.value, type, op.input === 'list');
  if (isEventVariableRef(value) && value.type !== type) throw new Error('Choose a variable compatible with the field.');
  if (field.kind === 'metadata' && field.name === 'runResult' && !validRunResultCondition(operator, value))
    throw new Error('Select a valid run result.');
  return { operator, value };
}

export function parseEventLiteral(value: unknown, type: ScalarType, list: boolean) {
  const parse = (v: unknown) => {
    if (v === undefined || v === null || typeof v === 'object') throw new Error('Enter a filter value.');
    if (type === 'number') {
      if (typeof v !== 'number' && typeof v !== 'string') throw new Error('Enter a valid number.');
      const n = Number(v);
      if (String(v).trim() === '' || !Number.isFinite(n) || (Number.isInteger(n) && !Number.isSafeInteger(n)))
        throw new Error('Enter a valid number; large integer IDs must be strings.');
      return n;
    }
    if (type === 'boolean') {
      const text = String(v).trim();
      if (text !== 'true' && text !== 'false') throw new Error('Enter true or false.');
      return text === 'true';
    }
    return String(v);
  };
  const values = list ? eventListValues(value) : [value];
  if (!values.length || values.length > 100) throw new Error('Enter 1–100 values for a list condition.');
  const typed = values.map(parse);
  return list ? typed : typed[0]!;
}

function toConditions<Rule>(group: RuleGroupType, encode: (rule: RuleType) => Rule) {
  if ((group.combinator !== 'and' && group.combinator !== 'or') || group.not)
    throw new Error('Unsupported filter group.');
  if (!group.rules.length) return undefined;
  return {
    combinator: group.combinator as 'and' | 'or',
    rules: group.rules.map((item): ConditionTree<Rule> => {
      if (!('rules' in item)) return encode(item);
      const nested = toConditions(item as RuleGroupType, encode);
      if (!nested) throw new Error('Remove empty filter groups.');
      return nested;
    }),
  };
}

export function clearEventConditions(filters: RuleGroupType, field: string) {
  const clearConditions = (group: RuleGroupType): RuleGroupType => ({
    ...group,
    rules: group.rules.map((rule) =>
      'rules' in rule ? clearConditions(rule as RuleGroupType) : rule.field === field ? { ...rule, field: '~' } : rule,
    ),
  });
  return clearConditions(filters);
}

// Every editor needs a root group, even for an absent filter or a single saved rule.
function restoreConditions<Rule extends object>(
  filter: ConditionTree<Rule> | undefined,
  decode: (rule: Rule) => RuleType,
): RuleGroupType {
  function restore(item: ConditionTree<Rule>): RuleType | RuleGroupType {
    if ('rules' in item) return { combinator: item.combinator, rules: item.rules.map(restore) };
    return decode(item);
  }
  const root = filter && restore(filter);
  return root && 'rules' in root ? root : { combinator: 'and', rules: root ? [root] : [] };
}

export function restoreEventFilter<F>(
  filter: WorkflowEventFilter<F> | undefined,
  encode: (f: F) => string,
): RuleGroupType {
  return restoreConditions<WorkflowEventRule<F>>(filter, (item) => restoreComparison(encode(item.field), item));
}

function restoreComparison(field: string, item: Pick<WorkflowEventRule, 'operator' | 'value'>): RuleType {
  const operator = operatorLabels[item.operator]?.[0];
  if (!operator) throw new Error('Unsupported saved query operator.');
  return { field, operator, value: item.value ?? '' };
}

export const defaultHistoryDays = 7;

export function restoreDistinctHistory(history: DistinctHistory) {
  return restoreConditions<DistinctValueRule>(history, (item) =>
    'operator' in item
      ? restoreComparison('distinct', item)
      : {
          field: 'distinct',
          operator: item.kind,
          value: { days: 'days' in item ? item.days : defaultHistoryDays },
        },
  );
}

export function toDistinctHistory(
  group: RuleGroupType | undefined,
  field: WorkflowEventField,
  type = 'string',
): DistinctHistory | undefined {
  if (!group) return undefined;
  const tree = toConditions<DistinctValueRule>(group, (rule) => {
    const kind = rule.operator;
    if (kind === 'first' || kind === 'returning' || kind === 'previous' || kind === 'notPrevious') return { kind };
    if (kind === 'active' || kind === 'inactive') {
      const days = Number(rule.value?.days);
      if (!Number.isInteger(days) || days < 1 || days > maxHistoryDays)
        throw new Error(`Enter a whole number of days between 1 and ${maxHistoryDays}.`);
      return { kind, days };
    }
    return comparison(rule, field, type);
  });
  // A legacy rule opens in AND. Keep an explicit OR for the next rule the user adds.
  const only = tree?.rules.length === 1 ? tree.rules[0] : undefined;
  return tree?.combinator === 'and' && only && !('rules' in only) ? only : tree;
}
