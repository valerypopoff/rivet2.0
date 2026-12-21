/** @jsxImportSource @emotion/react */
import { useEffect, useId, useState, type ReactNode } from 'react';
import { CollapsiblePanelToggle, collapsiblePanelStyles } from '../../app/src/components/CollapsiblePanel';

export function WorkflowEventsSection({
  title,
  label = title,
  storageLabel = label,
  className = '',
  children,
}: {
  title: string;
  label?: string;
  storageLabel?: string;
  className?: string;
  children: ReactNode;
}) {
  // Source labels are stable slots ("Source 1", etc.). Keep editable titles and query data out of storage.
  const key = `rivet.workflow-events.folded.${storageLabel}`;
  const [expanded, setExpanded] = useState(() => {
    try {
      return localStorage.getItem(key) !== '1';
    } catch {
      return true;
    }
  });
  useEffect(() => {
    // A keyed Combine source can move to another slot when an earlier source is removed.
    try {
      if (expanded) localStorage.removeItem(key);
      else localStorage.setItem(key, '1');
    } catch {
      // Folding still works when browser storage is unavailable.
    }
  }, [key, expanded]);
  const contentId = useId();
  return (
    <section css={collapsiblePanelStyles} className={`workflow-events-panel ${className}`} aria-label={label}>
      <h3 className={expanded ? 'collapsible-panel-toggle-container open' : 'collapsible-panel-toggle-container'}>
        <CollapsiblePanelToggle
          ariaControls={contentId}
          isOpen={expanded}
          label={title}
          onToggle={() => setExpanded((value) => !value)}
        />
      </h3>
      <div id={contentId} className="collapsible-panel-static-content workflow-events-panel-content" hidden={!expanded}>
        {children}
      </div>
    </section>
  );
}
