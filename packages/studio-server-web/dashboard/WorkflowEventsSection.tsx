import { useId, useState, type ReactNode } from 'react';
import ChevronRightIcon from 'majesticons/line/chevron-right-line.svg?react';

export function WorkflowEventsSection({
  title,
  label = title,
  className = '',
  children,
}: {
  title: string;
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(true);
  const contentId = useId();
  return (
    <section className={`workflow-events-panel ${className}`} aria-label={label}>
      <h3>
        <button
          type="button"
          className="workflow-events-section-toggle"
          aria-expanded={expanded}
          aria-controls={contentId}
          onClick={() => setExpanded((value) => !value)}
        >
          <ChevronRightIcon aria-hidden="true" />
          {title}
        </button>
      </h3>
      <div id={contentId} className="workflow-events-panel-content" hidden={!expanded}>
        {children}
      </div>
    </section>
  );
}
