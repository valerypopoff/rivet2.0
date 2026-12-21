import { Fragment, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { EventTableData, EventTableOrder } from '../../studio-server-shared/workflow-events-presentation';
import { EventSortButton } from './EventSortButton';
import { sortEventRows } from './workflowEventSort';

type DisplayProps = {
  label?: string;
  leadingHeader?: ReactNode;
  empty: string;
  pageOnly?: boolean;
};

type TableProps<T> = DisplayProps & {
  headers: string[];
  rows: T[];
  value(row: T, column: number, index: number): unknown;
  children(row: T): ReactNode;
  order?: EventTableOrder;
  page?: { index: number; size: number; reset(): void };
};

export function WorkflowEventTable<T>({
  headers,
  rows,
  value,
  children,
  order,
  label,
  leadingHeader,
  empty,
  pageOnly,
  page,
}: TableProps<T>) {
  const table = useRef<HTMLTableElement>(null);
  const [choice, setChoice] = useState<EventTableOrder & { header: string }>();
  // Follow the chosen header across column reordering, including the optional time split.
  const column = choice && headers[choice.column] !== choice.header ? headers.indexOf(choice.header) : choice?.column;
  const selected = choice && column !== undefined && column >= 0 ? { column, direction: choice.direction } : undefined;
  const active = selected ?? order;
  let indices = rows.map((_, i) => i);
  if (selected) indices = sortEventRows(indices, (i) => value(rows[i]!, selected.column, i), selected.direction);
  if (page) indices = indices.slice(page.index * page.size, (page.index + 1) * page.size);

  useLayoutEffect(() => {
    table.current?.parentElement?.scrollTo({ top: 0 });
  }, [choice, rows, page?.index]);
  return (
    <table ref={table} aria-label={label}>
      <thead>
        <tr>
          {leadingHeader}
          {headers.map((header, column) => {
            const direction = active?.column === column ? active.direction : undefined;
            return (
              <th key={column} scope="col" aria-label={header} aria-sort={direction}>
                <div className="event-column-heading">
                  {header}
                  <EventSortButton
                    label={header}
                    direction={direction}
                    pageOnly={pageOnly}
                    onSort={(direction) => {
                      setChoice({ column, header, direction });
                      page?.reset();
                    }}
                  />
                </div>
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {!rows.length && (
          <tr>
            <td colSpan={headers.length + Number(!!leadingHeader)}>{empty}</td>
          </tr>
        )}
        {indices.map((i) => (
          <Fragment key={i}>{children(rows[i]!)}</Fragment>
        ))}
      </tbody>
    </table>
  );
}

export function EventCellTable({
  table,
  highestFrequency,
  ...display
}: DisplayProps & {
  table: EventTableData & { countIndex?: number };
  highestFrequency?: number;
}) {
  return (
    <WorkflowEventTable
      {...display}
      headers={table.headers}
      rows={table.cells}
      order={table.order}
      value={(row, column, index) => {
        const key = table.sortKeys?.[column]?.[index];
        return key === undefined ? row[column] : key;
      }}
    >
      {(row) => (
        <tr>
          {display.leadingHeader && <td className="workflow-events-details-cell" aria-hidden="true" />}
          {row.map((cell, j) =>
            highestFrequency && j === table.countIndex ? (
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
      )}
    </WorkflowEventTable>
  );
}
