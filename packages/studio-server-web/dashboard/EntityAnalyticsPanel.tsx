import { useMemo, useState, type CSSProperties } from 'react';
import Button, { LoadingButton } from '@atlaskit/button';
import type { ScalarType } from '../../studio-server-shared/workflow-events-analytics';
import { EntityMeasurements } from './EntityMeasurements';
import { EventConditions } from './EventConditions';
import { analysisTable } from './entityAnalytics';
import { useEntityAnalytics, type AnalyticsProps } from './useEntityAnalytics';
import { WorkflowEventSelect } from './WorkflowEventSelect';
import { WorkflowEventsSection } from './WorkflowEventsSection';
import { encodeEventField, localTime } from './workflowEventsQuery';

export function EntityAnalyticsPanel(props: AnalyticsProps) {
  const d = props.draft;
  const c = useEntityAnalytics(props);
  const { latest } = c;
  const [entityName, setEntityName] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [path, setPath] = useState('');
  const [type, setType] = useState<ScalarType>('string');
  const editing = c.entities.find((e) => encodeEventField(e.field) === identifier);
  const normalizedName = entityName.trim().toLowerCase();
  const duplicateName = c.entities.some((e) => e !== editing && e.name.toLowerCase() === normalizedName);
  const dependentReports = editing
    ? c.reports.filter(({ query }) => query.entity && encodeEventField(query.entity) === identifier)
    : [];
  const pickIdentifier = (key: string) => {
    c.clearEntityFeedback();
    setIdentifier(key);
    const entity = c.entities.find((e) => encodeEventField(e.field) === key);
    if (entity || editing) setEntityName(entity?.name ?? '');
  };
  const saveEntity = async (remove = false) => {
    if (await c.saveEntity(entityName, identifier, remove)) {
      setEntityName('');
      setIdentifier('');
    }
  };
  const table = useMemo(() => c.report && analysisTable(c.report.query, c.report.result), [c.report]);
  const highestFrequency =
    c.report?.query.statistic === 'distribution' ? Math.max(0, ...c.report.result.rows.map((r) => Number(r.count))) : 0;
  if (c.accessDenied) return <p role="alert">Access to entity analytics was denied. Reopen the view to try again.</p>;
  if (c.loadError) return <p role="alert">{c.loadError} Reopen Entity analytics to retry.</p>;
  return (
    <div className="entity-analytics">
      <WorkflowEventsSection title="Entities">
        <p className="analytics-help">
          Name the things you want to measure. Events with the same ID form one history. Entities and reports are shared
          on this server.
        </p>
        {c.entities.length > 0 && (
          <div className="analytics-entities">
            {c.entities.map((e) => {
              const id = encodeEventField(e.field);
              return (
                <button
                  type="button"
                  key={id}
                  disabled={c.disabled}
                  onClick={() => pickIdentifier(id)}
                  aria-pressed={identifier === id}
                >
                  <strong>{e.name}</strong>
                  <span>{c.fields.find((f) => f.name === id)?.label}</span>
                </button>
              );
            })}
          </div>
        )}
        <div className="workflow-events-controls analytics-identity">
          <label>
            Entity name
            <input
              placeholder="e.g. Player"
              maxLength={100}
              value={entityName}
              disabled={c.disabled}
              onChange={(e) => {
                c.clearEntityFeedback();
                setEntityName(e.target.value);
              }}
            />
          </label>
          <label>
            Identified by
            <WorkflowEventSelect
              label="Identified by"
              searchable
              value={identifier}
              disabled={c.disabled}
              options={[
                { value: '', label: 'Choose an ID field' },
                ...c.fields.map((f) => ({ value: f.name, label: f.label })),
              ]}
              onChange={pickIdentifier}
            />
          </label>
          <Button
            isDisabled={c.disabled || !normalizedName || duplicateName || !c.fields.some((f) => f.name === identifier)}
            onClick={() => saveEntity()}
          >
            {editing ? 'Update entity' : 'Add entity'}
          </Button>
          {editing && (
            <Button
              appearance="danger"
              isDisabled={c.disabled || dependentReports.length > 0}
              onClick={() => saveEntity(true)}
            >
              Remove entity
            </Button>
          )}
        </div>
        {duplicateName && <p role="alert">Choose a unique entity name.</p>}
        {c.entityError && <p role="alert">{c.entityError}</p>}
        {dependentReports.length > 0 && (
          <p className="analytics-help" role="status">
            To remove this entity, first update or delete{' '}
            <strong>{dependentReports.map((r) => `“${r.name}”`).join(', ')}</strong>.
          </p>
        )}
      </WorkflowEventsSection>
      <hr />
      <div className="workflow-events-controls">
        <label>
          Saved reports
          <WorkflowEventSelect
            label="Saved reports"
            value={d.original?.id ?? ''}
            searchable
            disabled={c.disabled}
            options={[
              { value: '', label: 'Unsaved report' },
              ...c.reports.map((r) => ({ value: r.id, label: r.name })),
            ]}
            onChange={c.selectReport}
          />
        </label>
        <label>
          Report name
          <input
            value={d.name}
            maxLength={100}
            disabled={c.disabled}
            placeholder="Name this report"
            onChange={(e) => c.update({ name: e.target.value })}
          />
        </label>
        <Button isDisabled={c.disabled || c.conflict} onClick={() => c.saveReport()}>
          {d.original ? 'Update report' : 'Save report'}
        </Button>
        {d.original && (
          <Button appearance="danger" isDisabled={c.disabled || c.conflict} onClick={() => c.saveReport(true)}>
            Delete saved report
          </Button>
        )}
        {c.saved && <span role="status">{d.original ? 'Saved' : 'Report deleted'}</span>}
      </div>
      {c.conflict && (
        <div className="workflow-events-controls">
          <span role="alert">
            This report was {latest ? 'changed' : 'deleted'} in another session. Your edits are still here.
          </span>
          {latest && (
            <Button isDisabled={c.disabled} onClick={() => c.selectReport(latest.id)}>
              Reload latest
            </Button>
          )}
          <Button isDisabled={c.disabled} onClick={() => c.update({ original: null, name: '' })}>
            Keep as a copy
          </Button>
        </div>
      )}
      <WorkflowEventsSection title="Event source">
        <div className="workflow-events-controls analytics-source">
          <label>
            Event name
            <input
              list="analytics-names"
              placeholder="All events"
              value={d.eventName}
              onChange={(e) => c.update({ eventName: e.target.value })}
            />
          </label>
          <datalist id="analytics-names">
            {c.eventNames.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <label>
            From (local time)
            <input
              type="datetime-local"
              step="0.001"
              value={localTime(d.from)}
              onChange={(e) => c.update({ from: e.target.value })}
            />
          </label>
          <label>
            To (exclusive, local time)
            <input
              type="datetime-local"
              step="0.001"
              value={localTime(d.to)}
              onChange={(e) => c.update({ to: e.target.value })}
            />
          </label>
          <LoadingButton isLoading={c.busy === 'fields'} isDisabled={!!c.busy} onClick={() => c.run('fields')}>
            Find fields
          </LoadingButton>
        </div>
        {!c.sample?.length && c.busy !== 'fields' && (
          <p className="analytics-help">Use Find fields to sample matching events, or add a data path below.</p>
        )}
        <details className="analytics-extra">
          <summary>Custom fields{d.custom.length ? ` (${d.custom.length})` : ''}</summary>
          <div className="workflow-events-controls">
            <input
              aria-label="Data field path"
              placeholder="Data path, e.g. thread.id"
              value={path}
              onChange={(e) => setPath(e.target.value)}
            />
            <WorkflowEventSelect
              label="Field type"
              value={type}
              options={['string', 'number', 'boolean'].map((value) => ({ value, label: value }))}
              onChange={(v) => setType(v as ScalarType)}
            />
            <Button
              onClick={() => {
                if (c.addField(path, type)) setPath('');
              }}
            >
              Add field
            </Button>
          </div>
          <ul className="workflow-events-custom-fields">
            {d.custom.map((f) => {
              const key = encodeEventField(f.field);
              const label = c.fields.find((item) => item.name === key)?.label;
              return (
                <li key={key}>
                  <code>{label}</code>
                  <span>{f.type}</span>
                  <button type="button" aria-label={`Remove custom field ${label}`} onClick={() => c.removeField(key)}>
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        </details>
      </WorkflowEventsSection>
      <WorkflowEventsSection title="Event conditions" className="workflow-events-conditions">
        <EventConditions fields={c.fields} query={d.filters} onChange={(filters) => c.update({ filters })} />
      </WorkflowEventsSection>
      <WorkflowEventsSection title="Report">
        <EntityMeasurements draft={d} fields={c.fields} entities={c.entities} update={c.update} />
      </WorkflowEventsSection>
      <div className="workflow-events-controls">
        <LoadingButton
          appearance="primary"
          isDisabled={!!c.busy || c.disabled}
          isLoading={c.busy === 'report'}
          onClick={() => c.run('report')}
        >
          Run report
        </LoadingButton>
        <LoadingButton
          isDisabled={!!c.busy || c.disabled}
          isLoading={c.busy === 'export'}
          onClick={() => c.run('export')}
        >
          Export CSV
        </LoadingButton>
        {c.busy === 'fields' && <span role="status">Finding fields…</span>}
        {c.stale && <span role="status">Settings changed. Run the report to update the results.</span>}
      </div>
      {c.error && <p role="alert">{c.error}</p>}
      {table && c.report && (
        <>
          <p className="analytics-help">
            {c.report.result.matched} matching events · {c.report.result.invalidKeys} missing or invalid IDs or groups ·{' '}
            {c.report.result.excluded} unavailable measurements
          </p>
          {table.cells.length === 0 ? (
            <p>No measurements for these settings.</p>
          ) : (
            <div className="workflow-events-results">
              <table aria-label="Analytics results">
                <thead>
                  <tr>
                    {table.headers.map((header, i) => (
                      <th key={i} scope="col">
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.cells.map((row, i) => (
                    <tr key={i}>
                      {row.map((cell, j) =>
                        highestFrequency && j === row.length - 1 ? (
                          <td
                            key={j}
                            className="analytics-frequency"
                            style={{ '--frequency': `${(100 * Number(cell)) / highestFrequency}%` } as CSSProperties}
                          >
                            {cell}
                          </td>
                        ) : (
                          <td key={j}>{cell}</td>
                        ),
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
