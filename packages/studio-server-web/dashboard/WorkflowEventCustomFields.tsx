import { useState } from 'react';
import Button from '@atlaskit/button';
import { maxCustomFields, type ScalarType, type TypedField } from '../../studio-server-shared/workflow-events-types';
import { WorkflowEventSelect } from './WorkflowEventSelect';
import { WorkflowEventsSection } from './WorkflowEventsSection';
import { encodeEventField, eventScalarType, customFieldEdit, fieldTypeOptions } from './workflowEventFields';
import { eventPathLabel } from '../../studio-server-shared/workflow-events-presentation';

export function useCustomFieldInput() {
  const [path, setPath] = useState('');
  const [type, setType] = useState<ScalarType>('string');
  return { path, setPath, type, setType: (value: string) => setType(eventScalarType(value)) };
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
    const edit = customFieldEdit(fields, path, type);
    if (edit === 'invalid') return setError('Enter a field path, or a JSON array of path segments (at most eight).');
    if (edit === 'full')
      return setError(`Use at most ${maxCustomFields} custom fields. Remove one before adding another.`);
    setCustomFields(edit(fields));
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
        <WorkflowEventSelect label="Field type" value={type} onChange={setType} options={fieldTypeOptions} />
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
