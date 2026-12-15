import { useState } from 'react';
import Button from '@atlaskit/button';
import type { ScalarType, TypedField } from '../../studio-server-shared/workflow-events-analytics';
import { WorkflowEventSelect } from './WorkflowEventSelect';
import { WorkflowEventsSection } from './WorkflowEventsSection';
import { encodeEventField, eventPathLabel, eventScalarType, parseEventDataPath } from './workflowEventsQuery';

export function useCustomFieldInput() {
  const [path, setPath] = useState('');
  const [type, setType] = useState<ScalarType>('string');
  return { path, setPath, type, setType };
}

export function WorkflowEventCustomFields({
  label,
  input: { path, setPath, type, setType },
  fields,
  setCustomFields,
  removeField,
}: {
  label?: string;
  input: ReturnType<typeof useCustomFieldInput>;
  fields: TypedField[];
  setCustomFields: (fields: TypedField[]) => void;
  removeField: (name: string) => void;
}) {
  const [error, setError] = useState('');
  const dataFields = fields.flatMap(({ field, type }) => (field.kind === 'data' ? [{ field, type }] : []));
  function addField() {
    let field: TypedField['field'];
    try {
      field = parseEventDataPath(path);
    } catch {
      setError('Enter a field path, or a JSON array of path segments (at most eight).');
      return;
    }
    const key = encodeEventField(field);
    const rest = fields.filter((item) => encodeEventField(item.field) !== key);
    if (dataFields.length >= 256 && rest.length === fields.length) {
      setError('Use at most 256 custom fields. Remove one before adding another.');
      return;
    }
    setCustomFields([...rest, { field, type }]);
    setPath('');
    setError('');
  }

  return (
    <WorkflowEventsSection title="Custom fields" label={label}>
      <div className="workflow-events-controls">
        <input
          className="workflow-events-custom-path"
          aria-label="Data field path"
          value={path}
          aria-invalid={!!error}
          onChange={(e) => {
            setPath(e.target.value);
            setError('');
          }}
          placeholder={'Data path, e.g. user_id or ["a.b"]'}
        />
        <WorkflowEventSelect
          label="Field type"
          value={type}
          onChange={(value) => setType(eventScalarType(value))}
          options={['string', 'number', 'boolean'].map((value) => ({ value, label: value }))}
        />
        <Button onClick={addField}>Add field</Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {dataFields.length > 0 && (
        <ul className="workflow-events-custom-fields">
          {dataFields.map(({ field, type }) => {
            const key = encodeEventField(field);
            const name = eventPathLabel(field.path);
            return (
              <li key={key}>
                <code>{name}</code>
                <span>{type}</span>
                <button
                  type="button"
                  aria-label={`Remove custom field ${name}`}
                  onClick={() => {
                    setError('');
                    removeField(key);
                  }}
                >
                  ×
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </WorkflowEventsSection>
  );
}
