import { createRoot } from 'react-dom/client';
import type { ComponentProps } from 'react';
import WorkflowEventDashboard from './WorkflowEventDashboard';

export function mountDashboard(root: HTMLElement, props: ComponentProps<typeof WorkflowEventDashboard>) {
  root.className = '';
  createRoot(root).render(<WorkflowEventDashboard {...props} />);
}
