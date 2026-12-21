import type { SortDirection } from '../../studio-server-shared/workflow-events-presentation';

export function EventSortButton({
  label,
  direction,
  initial = 'ascending',
  pageOnly,
  caption,
  onSort,
}: {
  label: string;
  direction?: SortDirection;
  initial?: SortDirection;
  pageOnly?: boolean;
  caption?: string;
  onSort(direction: SortDirection): void;
}) {
  const next = !direction ? initial : direction === 'ascending' ? 'descending' : 'ascending';
  const action = `Sort ${pageOnly ? 'this page ' : ''}by ${label} ${next}`;
  return (
    <button
      type="button"
      className="event-sort-button"
      title={action}
      aria-label={action}
      aria-pressed={caption ? !!direction : undefined}
      data-direction={direction}
      onClick={() => onSort(next)}
    >
      {caption}
      <svg
        viewBox="0 0 16 16"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {!direction ? (
          <path d="M5 13V3L2 6M5 3l3 3M11 3v10l-3-3m3 3 3-3" />
        ) : (
          <path
            d="M8 14V2M3.5 6.5 8 2l4.5 4.5"
            transform={direction === 'descending' ? 'rotate(180 8 8)' : undefined}
          />
        )}
      </svg>
    </button>
  );
}
