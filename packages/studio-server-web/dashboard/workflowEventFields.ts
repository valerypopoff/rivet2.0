import type { CombineField } from '../../studio-server-shared/workflow-events-combine';
import { rawEventColumnLabel, workflowEventColumnLabel } from '../../studio-server-shared/workflow-events-presentation';
import {
  WORKFLOW_EVENT_DEFAULT_COLUMNS,
  WORKFLOW_EVENT_METADATA_FIELDS,
  isWorkflowEventPathSegment,
  eventMetadataType,
  scalarTypes,
  maxCustomFields,
  type ScalarType,
  type TypedField,
  type WorkflowEventField,
  type WorkflowEventColumn,
} from '../../studio-server-shared/workflow-events-types';

export const encodeEventField = (field: WorkflowEventField) => JSON.stringify(field);
export const encodeEventColumn = (column: WorkflowEventColumn) =>
  typeof column === 'string' ? column : encodeEventField(column);
export const decodeEventColumn = (column: string): WorkflowEventColumn =>
  WORKFLOW_EVENT_DEFAULT_COLUMNS.some((name) => name === column)
    ? (column as (typeof WORKFLOW_EVENT_DEFAULT_COLUMNS)[number])
    : decodeEventField(column);

export const fieldTypeOptions = scalarTypes.map((value) => ({ value, label: value }));

// A type change is allowed even at capacity. Apply the edit to the latest
// fields so an in-flight discovery cannot discard unrelated selections.
export function customFieldEdit(fields: TypedField[], text: string, type: ScalarType) {
  let field: WorkflowEventField;
  try {
    const path: unknown = text.startsWith('[') ? JSON.parse(text) : text.split('.');
    field = decodeEventField(JSON.stringify({ kind: 'data', path }));
  } catch {
    return 'invalid';
  }
  const key = encodeEventField(field);
  const matches = (item: TypedField) => encodeEventField(item.field) === key;
  if (fields.filter((f) => f.field.kind === 'data').length >= maxCustomFields && !fields.some(matches)) return 'full';
  return (current: TypedField[]) => [...current.filter((item) => !matches(item)), { field, type }];
}

export function decodeEventField(value: string): WorkflowEventField {
  const field = JSON.parse(value) as WorkflowEventField;
  if (
    !field ||
    (field.kind === 'metadata'
      ? !WORKFLOW_EVENT_METADATA_FIELDS.includes(field.name)
      : field.kind !== 'data' ||
        !Array.isArray(field.path) ||
        !field.path.length ||
        field.path.length > 8 ||
        !field.path.every(isWorkflowEventPathSegment))
  )
    throw new Error('Select a valid field.');
  return field;
}

export function eventScalarType(type?: string): ScalarType {
  return scalarTypes.find((value) => value === type) ?? 'string';
}

export function eventFieldType(field: CombineField, hint?: string): ScalarType {
  return field.kind === 'metadata' ? eventMetadataType(field.name) : eventScalarType(hint);
}

export function sampledEventType(types: string[]): ScalarType {
  const values = types.filter((type) => type !== 'null');
  return values.length === 1 ? eventScalarType(values[0]) : 'string';
}

// Later definitions take precedence over inferred types. Metadata is fixed.
export function workflowEventFields(items: { field: WorkflowEventField; type?: ScalarType }[]) {
  const map = new Map<string, TypedField>();
  for (const name of WORKFLOW_EVENT_METADATA_FIELDS) {
    const field = { kind: 'metadata', name } as const;
    map.set(encodeEventField(field), { field, type: eventMetadataType(name) });
  }
  for (const { field, type } of items) {
    if (field.kind === 'data') map.set(encodeEventField(field), { field, type: eventScalarType(type) });
  }
  return Array.from(map, ([name, { field, type }]) => ({ field, name, label: rawEventColumnLabel(field), type }));
}

// Only the draft owns the types of its selections. Discovery can change or be cleared.
export function selectedDataFields(fields: ReturnType<typeof workflowEventFields>, names: Set<string>): TypedField[] {
  return fields.filter((f) => f.field.kind === 'data' && names.has(f.name)).map(({ field, type }) => ({ field, type }));
}

// Saved selections and the applied chart can outlive the discovery sample.
export function withSelectedEventFields(options: { value: string; label: string }[], selected: string[]) {
  const result = [...options];
  for (const value of selected) {
    if (value && !result.some((option) => option.value === value))
      result.push({ value, label: rawEventColumnLabel(decodeEventField(value)) });
  }
  return result;
}

/** Keep selected fields available even if the latest discovery sample omits them. */
export function workflowEventColumns(fields: { name: string }[], selected: string[], timeZone?: string) {
  const keys = new Set([...WORKFLOW_EVENT_DEFAULT_COLUMNS, ...fields.map((field) => field.name), ...selected]);
  const options = new Map(
    [...keys].map((value) => {
      const field = decodeEventColumn(value);
      return [
        value,
        { value, field, label: field === 'time' && timeZone ? `Time (${timeZone})` : workflowEventColumnLabel(field) },
      ];
    }),
  );
  return { columnOptions: [...options.values()], columns: selected.map((key) => options.get(key)!) };
}
