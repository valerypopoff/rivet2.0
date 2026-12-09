import { useState } from 'react';
import Button from '@atlaskit/button';
import type { WorkflowEventRow } from '../../studio-server-shared/workflow-events-types';
import type { CombineSelector } from '../../studio-server-shared/workflow-events-combine';
import { WorkflowEventSelect } from './WorkflowEventSelect';
import { WorkflowEventsSection } from './WorkflowEventsSection';
import { EventConditions } from './EventConditions';
import { parseEventDataPath } from './workflowEventsQuery';
import { sourceFields, type CombineDraft } from './workflowEventsCombineDraft';
type Source = CombineDraft['sources'][number];
const options = (values: string[]) => values.map((value) => ({ value, label: value }));
const pickOptions = [
  { value: 'latest', label: 'Latest recorded' },
  { value: 'first', label: 'First recorded' },
  { value: 'all', label: 'One row per match' },
];
export function recentCombineSources(rows: WorkflowEventRow[]) {
  const names = new Set<string>();
  const nodes = new Map<
    string,
    { value: string; label: string; selector: Extract<CombineSelector, { kind: 'node' }> }
  >();
  for (const {
    eventName,
    projectId,
    metadata: { graphId, nodeId, nodeName },
  } of rows) {
    names.add(eventName);
    if (typeof graphId !== 'string' || typeof nodeId !== 'string') continue;
    const value = JSON.stringify([projectId, graphId, nodeId]);
    if (!nodes.has(value))
      nodes.set(value, {
        value,
        label: `${nodeName ?? nodeId} · ${projectId} / ${graphId} / ${nodeId}`,
        selector: { kind: 'node', projectId, graphId, nodeId },
      });
  }
  return { names: [...names], nodes: [...nodes.values()] };
}

export function CombineEventSource({
  s,
  index,
  update,
  remove,
  recent,
  discover,
  disableDiscover,
  matching,
  onError,
}: {
  s: Source;
  index: number;
  update: (fn: (s: Source) => Source) => void;
  remove?: () => void;
  recent: ReturnType<typeof recentCombineSources>;
  discover: () => void;
  disableDiscover: boolean;
  matching: boolean;
  onError: (v: string) => void;
}) {
  const [path, setPath] = useState(''),
    [type, setType] = useState('string');
  const set = (part: Partial<Source>) => update((old) => ({ ...old, ...part }));
  const fields = sourceFields(s),
    opts = fields.map((f) => ({ value: f.name, label: f.label }));
  return (
    <WorkflowEventsSection
      title={`${index ? 'Additional source' : 'Base source'}: ${s.label.trim() || `Source ${index + 1}`}`}
      label={'Source ' + (index + 1)}
      className="workflow-events-conditions"
    >
      <div className="workflow-events-controls">
        <label>
          Source name
          <input value={s.label} maxLength={100} onChange={(e) => set({ label: e.target.value })} />
        </label>
        <label>
          Select by
          <WorkflowEventSelect
            label={'Select by for ' + s.label}
            value={s.selector.kind}
            options={[
              { value: 'event', label: 'Event name' },
              { value: 'node', label: 'Emitting node' },
            ]}
            onChange={(v) =>
              set({
                selector:
                  v === 'event'
                    ? { kind: 'event', eventName: '' }
                    : { kind: 'node', projectId: '', graphId: '', nodeId: '' },
              })
            }
          />
        </label>
        {s.selector.kind === 'event' ? (
          <>
            <label>
              Event name
              <input
                aria-label="Event name"
                list={'combine-names-' + s.id}
                value={s.selector.eventName}
                onChange={(e) => set({ selector: { kind: 'event', eventName: e.target.value } })}
              />
            </label>
            <datalist id={'combine-names-' + s.id}>
              {recent.names.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </datalist>
          </>
        ) : (
          <>
            {recent.nodes.length > 0 && (
              <WorkflowEventSelect
                label="Node from recent events"
                value=""
                options={[{ value: '', label: 'Choose a recent node' }, ...recent.nodes]}
                onChange={(value) => {
                  const node = recent.nodes.find((n) => n.value === value);
                  if (node) set({ selector: node.selector });
                }}
              />
            )}
            {(['projectId', 'graphId', 'nodeId'] as const).map((k) => (
              <label key={k}>
                {{ projectId: 'Project ID', graphId: 'Graph ID', nodeId: 'Node ID' }[k]}
                <input
                  value={s.selector.kind === 'node' ? s.selector[k] : ''}
                  onChange={(e) => {
                    if (s.selector.kind === 'node') set({ selector: { ...s.selector, [k]: e.target.value } });
                  }}
                />
              </label>
            ))}
          </>
        )}
        <label>
          Repeated matches
          <WorkflowEventSelect
            label={'Repeated matches for ' + s.label}
            value={s.pick}
            options={pickOptions}
            onChange={(v) => set({ pick: v as Source['pick'] })}
          />
        </label>
        {index > 0 && (
          <label>
            Missing matches
            <WorkflowEventSelect
              label={'Missing matches for ' + s.label}
              value={s.required ? 'required' : 'keep'}
              options={[
                { value: 'keep', label: 'Keep base rows' },
                { value: 'required', label: 'Require a match' },
              ]}
              onChange={(v) => set({ required: v === 'required' })}
            />
          </label>
        )}
        {remove && <Button onClick={remove}>Remove source</Button>}
      </div>
      <div className="workflow-events-controls">
        <label>
          Data path
          <input value={path} placeholder={'user_id or ["a.b"]'} onChange={(e) => setPath(e.target.value)} />
        </label>
        <WorkflowEventSelect
          label={'Data type for ' + s.label}
          value={type}
          options={options(['string', 'number', 'boolean'])}
          onChange={setType}
        />
        <Button
          onClick={() => {
            try {
              const field = parseEventDataPath(path);
              if (s.fields.length >= 256 && !s.fields.some((f) => JSON.stringify(f.field) === JSON.stringify(field))) {
                onError('Use at most 256 custom fields per source.');
                return;
              }
              update((old) => ({
                ...old,
                fields: [
                  ...old.fields.filter((f) => JSON.stringify(f.field) !== JSON.stringify(field)),
                  { field, type: type as 'string' | 'number' | 'boolean' },
                ],
              }));
              setPath('');
            } catch {
              onError('Enter a valid data path.');
            }
          }}
        >
          Add field
        </Button>
        <Button isDisabled={disableDiscover} onClick={discover}>
          Suggest fields
        </Button>
      </div>
      {s.fields.length > 0 && (
        <ul className="workflow-events-custom-fields">
          {s.fields.map((f) => (
            <li key={JSON.stringify(f.field)}>
              <code>{f.field.kind === 'data' ? f.field.path.join(' › ') : f.field.name}</code> {f.type}
              <button
                type="button"
                aria-label={'Remove ' + (f.field.kind === 'data' ? f.field.path.join('.') : f.field.name)}
                onClick={() => set({ fields: s.fields.filter((x) => x !== f) })}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {matching && (
        <div className="workflow-events-controls">
          {s.keys.map((key, i) => (
            <label key={i}>
              Match key {i + 1}
              <WorkflowEventSelect
                label={'Key ' + (i + 1) + ' for ' + s.label}
                value={key}
                options={[{ value: '', label: 'Choose field' }, ...opts]}
                onChange={(v) => set({ keys: s.keys.map((k, j) => (i === j ? v : k)) })}
                searchable
              />
            </label>
          ))}
        </div>
      )}
      <h4>Source conditions</h4>
      <EventConditions
        typedOperators
        fields={fields}
        query={s.conditions}
        onChange={(conditions) => set({ conditions })}
      />
    </WorkflowEventsSection>
  );
}
