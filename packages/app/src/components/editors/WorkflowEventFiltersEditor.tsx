import Button from '@atlaskit/button';
import type { QueryWorkflowEventsNode } from '@valerypopoff/rivet2-core';
import { Suspense, useState } from 'react';
import { useRivetAppHostUiConfig } from '../../providers/HostUiConfigContext.js';
import { useNodeEditorDataChange } from '../nodeEditor/NodeEditorSessionContext.js';
import type { SharedEditorProps } from './SharedEditorProps.js';

export function WorkflowEventFiltersEditor({ node, onChange, isDisabled, isReadonly }: SharedEditorProps) {
  const { WorkflowEventQueryBuilder } = useRivetAppHostUiConfig();
  const change = useNodeEditorDataChange(node, onChange);
  const [open, setOpen] = useState(false);
  if (!WorkflowEventQueryBuilder) return null;
  return (
    <>
      <Button isDisabled={isDisabled || isReadonly} onClick={() => setOpen(true)}>
        Build query
      </Button>
      {open && (
        <Suspense fallback={<span role="status">Loading filters…</span>}>
          <WorkflowEventQueryBuilder
            key={node.id}
            query={(node as QueryWorkflowEventsNode).data.query}
            onApply={(query) => {
              change('query', query);
              setOpen(false);
            }}
            onClose={() => setOpen(false)}
          />
        </Suspense>
      )}
    </>
  );
}
