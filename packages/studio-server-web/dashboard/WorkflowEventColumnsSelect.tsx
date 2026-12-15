import { useEffect } from 'react';
import Button from '@atlaskit/button';
import ViewColumnsIcon from 'majesticons/line/view-columns-line.svg?react';
import { components, type MultiValueProps } from '@atlaskit/select';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useSensor,
  useSensors,
  type KeyboardSensorProps,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, hasSortableData, useSortable } from '@dnd-kit/sortable';
import { WorkflowEventPicker, type WorkflowEventOption } from './WorkflowEventSelect';

const columnStep: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

// The default keyboard sensor listens on document even after focus moves into a text field.
// Scope its shortcuts to the active handle and cancel as soon as that handle loses focus.
class ColumnKeyboardSensor {
  static activators = KeyboardSensor.activators;
  autoScrollEnabled = true;

  constructor({ activeNode, context, onStart, onMove, onEnd, onCancel }: KeyboardSensorProps) {
    const handle = activeNode.activatorNode.current;
    if (!handle || !hasSortableData(activeNode)) {
      onCancel();
      return;
    }
    const { items, index } = activeNode.data.current.sortable;
    let position = index;
    const owner = new AbortController();
    const finish = (commit: boolean) => {
      owner.abort();
      if (commit) onEnd();
      else onCancel();
    };
    handle.addEventListener('blur', () => finish(false), { signal: owner.signal });
    handle.addEventListener(
      'keydown',
      (key) => {
        const step = columnStep[key.code] ?? 0;
        if (!step && !['Escape', 'Space', 'Enter'].includes(key.code)) return;
        key.preventDefault();
        key.stopPropagation();
        if (key.code === 'Escape') return finish(false);
        if (key.code === 'Enter' || key.code === 'Space') return finish(true);
        // Use list order. A geometrically closer chip can be on a different row.
        const next = items[position + step];
        const origin = context.current.active?.rect.current.initial;
        const target = next === undefined ? undefined : context.current.droppableRects.get(next);
        if (!origin || !target) return;
        position += step;
        onMove({
          x: target.left - origin.left + (target.width - origin.width) / 2,
          y: target.top - origin.top + (target.height - origin.height) / 2,
        });
      },
      { signal: owner.signal },
    );
    onStart({ x: 0, y: 0 });
  }
}

function SortableColumn(props: MultiValueProps<WorkflowEventOption, true>) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: props.data.value,
  });
  return (
    <components.MultiValue
      {...props}
      innerProps={{
        ...props.innerProps,
        ref: setNodeRef,
        style: {
          transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
          transition,
          zIndex: isDragging ? 1 : undefined,
        },
        // Keep the select from opening or handling the drag sensor's keys.
        onMouseDown: (event) => event.stopPropagation(),
        onKeyDown: (event) => {
          if (event.key !== 'Escape') event.stopPropagation();
        },
      }}
      removeProps={{ ...props.removeProps, 'aria-label': `Remove ${props.data.label}` }}
    >
      <span
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        className="workflow-event-column-handle"
        aria-label={`Reorder ${props.data.label}`}
        title={props.data.label}
      >
        {props.children}
      </span>
    </components.MultiValue>
  );
}

export function WorkflowEventColumnsToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <Button
      className="workflow-events-expand"
      spacing="none"
      aria-label="Choose columns"
      aria-expanded={open}
      aria-controls={open ? 'workflow-event-columns' : undefined}
      title={open ? 'Hide columns picker' : 'Show columns picker'}
      isSelected={open}
      onClick={onToggle}
    >
      <ViewColumnsIcon aria-hidden="true" />
    </Button>
  );
}

export function WorkflowEventColumnsSelect({
  options,
  columns,
  onChange,
  onDraggingChange,
}: {
  options: WorkflowEventOption[];
  columns: WorkflowEventOption[];
  onChange: (columns: string[]) => void;
  onDraggingChange: (dragging: boolean) => void;
}) {
  const sensors = useSensors(useSensor(PointerSensor), useSensor(ColumnKeyboardSensor));
  const ids = columns.map((column) => column.value);
  const indexOf = ({ id }: { id: UniqueIdentifier }) => ids.indexOf(String(id));
  // Switching views can unmount the picker while a keyboard drag is active.
  useEffect(() => () => onDraggingChange(false), [onDraggingChange]);
  return (
    <div className="workflow-events-columns">
      <DndContext
        sensors={sensors}
        accessibility={{
          restoreFocus: false,
          announcements: {
            onDragStart: ({ active }) => `Moving ${columns[indexOf(active)]?.label}.`,
            onDragOver: ({ over }) => (over ? `Position ${indexOf(over) + 1} of ${ids.length}.` : undefined),
            onDragEnd: ({ over }) => (over ? `Dropped at position ${indexOf(over) + 1}.` : 'Move cancelled.'),
            onDragCancel: () => 'Move cancelled.',
          },
        }}
        collisionDetection={(args) => (args.pointerCoordinates ? pointerWithin(args) : closestCenter(args))}
        onDragStart={() => onDraggingChange(true)}
        onDragCancel={() => onDraggingChange(false)}
        onDragEnd={({ active, over }) => {
          onDraggingChange(false);
          if (!over || over.id === active.id) return;
          const from = indexOf(active);
          const to = indexOf(over);
          if (from >= 0 && to >= 0) onChange(arrayMove(ids, from, to));
        }}
      >
        <SortableContext items={ids}>
          <WorkflowEventPicker<true>
            inputId="workflow-event-columns"
            aria-label="Columns"
            // Grow the chips toward the table without pushing the open menu down over its toggle.
            menuPlacement="top"
            components={{ MultiValue: SortableColumn }}
            isMulti
            isSearchable
            isClearable
            closeMenuOnSelect={false}
            hideSelectedOptions={false}
            options={options}
            value={columns}
            onChange={(selected) => onChange(selected.map((option) => option.value))}
            placeholder="Choose columns…"
          />
        </SortableContext>
      </DndContext>
    </div>
  );
}
