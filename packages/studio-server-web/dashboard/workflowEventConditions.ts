import type { RuleGroupType, RuleType } from 'react-querybuilder';
import {
  eventOperatorInputs,
  type WorkflowEventFilter,
  type WorkflowEventRule,
} from '../../studio-server-shared/workflow-events-types';
import { decodeEventField } from './workflowEventFields';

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

// Keep each saved value on one editable line, including literal separators and empty strings.
export function eventFilterListText(value: unknown): string {
  return eventFilterValues(value)
    .map(String)
    .map((line) => (!line.trim() || /[,"\r\n]/.test(line) ? JSON.stringify(line) : line))
    .join('\n');
}

export function eventFilterValues(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return String(value)
    .split(/\r\n?|\n/)
    .flatMap((line) => {
      if (line.startsWith('"') && line.endsWith('"')) {
        try {
          return [JSON.parse(line) as string];
        } catch {
          // Keep partially typed quotes editable.
        }
      }
      return line.split(',').filter((item) => item.trim());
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
export function toTypedEventFilter<F>(
  group: RuleGroupType,
  fieldTypes: ReadonlyMap<string, string>,
  decode: (name: string) => F,
): WorkflowEventFilter<F> | undefined {
  if (!['and', 'or'].includes(group.combinator) || group.not) throw new Error('Unsupported filter group.');
  if (!group.rules.length) return undefined;
  return {
    combinator: group.combinator as 'and' | 'or',
    rules: group.rules.map((item) => {
      if ('rules' in item) {
        const nested = toTypedEventFilter(item as RuleGroupType, fieldTypes, decode);
        if (!nested) throw new Error('Remove empty filter groups.');
        return nested;
      }
      const rule = item as RuleType;
      const op = conditionOperators.find(({ name }) => name === rule.operator);
      if (!op || rule.field === '~' || (rule.valueSource && rule.valueSource !== 'value'))
        throw new Error('Complete or remove the unfinished filter.');
      const operator = op.code;
      const field = decode(rule.field);
      const type = fieldTypes.get(rule.field) ?? 'string';
      if (!supportsEventOperator(op, type)) throw new Error('Choose an operator compatible with the field type.');
      if (op.input === 'none') return { field, operator };
      if (rule.value === null || rule.value === undefined) throw new Error('Enter a filter value.');
      const parse = (v: unknown) => {
        if (v === undefined || v === null) throw new Error('Enter a filter value.');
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
      if (op.input === 'list') {
        const values = eventFilterValues(rule.value);
        if (!values.length || values.length > 100) throw new Error('Enter 1–100 values for a list condition.');
        return { field, operator, value: values.map(parse) };
      }
      return { field, operator, value: parse(rule.value) };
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
export function restoreEventFilter<F>(
  filter: WorkflowEventFilter<F> | undefined,
  encode: (f: F) => string,
): RuleGroupType {
  function restore(item: WorkflowEventFilter<F>): RuleType | RuleGroupType {
    if ('rules' in item) return { combinator: item.combinator, rules: item.rules.map(restore) };
    const operator = conditionOperators.find(({ code }) => code === item.operator)?.name;
    if (!operator) throw new Error('Unsupported saved query operator.');
    return { field: encode(item.field), operator, value: item.value ?? '' };
  }
  const root = filter && restore(filter);
  return root && 'rules' in root ? root : { combinator: 'and', rules: root ? [root] : [] };
}
