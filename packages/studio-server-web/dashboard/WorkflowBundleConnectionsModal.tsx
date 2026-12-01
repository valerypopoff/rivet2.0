import ModalDialog, { ModalBody } from '@atlaskit/modal-dialog';
import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import ELK, { type ELK as LayoutEngine } from 'elkjs/lib/elk-api';
import layoutWorkerUrl from 'elkjs/lib/elk-worker.min.js?url';
import type {
  WorkflowFolderItem,
  WorkflowProjectItem,
  WorkflowSavedProjectReferences,
} from '../../studio-server-shared/workflow-types';
import { useWorkflowPublicationReferences } from './WorkflowPublicationReferences';
import { getWorkflowProjectPublicationStatus } from './workflowProjectPublicationStatus';
import { getWorkflowProjectStatusLabel } from './projectSettingsForm';
import { buildBundleProjectConnections } from './bundleProjectConnections';
import {
  createProjectConnectionsLayoutInput,
  getConnectionProjectPath,
  readProjectConnectionsLayout,
  CONNECTION_PATH_FONT,
  CONNECTION_PATH_LINE_HEIGHT,
  type ProjectConnectionsLayout,
} from './bundleProjectConnectionsLayout';
import './WorkflowBundleConnectionsModal.css';
import { useWorkflowReferenceRecovery } from './useWorkflowReferenceRecovery';
import { WorkflowReferenceDiagnostics } from './WorkflowReferenceDiagnostics';
import { overlayRecoveredReferences, type ReferenceRecoveryCache } from './workflowReferenceRecovery';

const EMPTY_REFERENCES = new Map<string, WorkflowSavedProjectReferences>();
const EMPTY_RECOVERY_CACHE: ReferenceRecoveryCache = new Map();
const NO_REFRESH = () => {};

export function WorkflowBundleConnectionsModal({
  bundleId,
  bundle,
  projects,
  returnFocusTo,
  onClose: finishClose,
  onOpen,
}: {
  bundleId: string;
  bundle?: WorkflowFolderItem;
  projects: WorkflowProjectItem[];
  returnFocusTo?: HTMLElement;
  onClose(): void;
  onOpen(project: WorkflowProjectItem): void;
}) {
  const references = useWorkflowPublicationReferences();
  const saved = references?.savedReferencesByProject ?? EMPTY_REFERENCES;
  // Recovery eligibility uses canonical dependencies; recovered facts stay advisory.
  const savedGraph = useMemo(
    () => buildBundleProjectConnections(bundleId, bundle ? projects : [], saved),
    [bundleId, bundle, projects, saved],
  );
  const recovery = useWorkflowReferenceRecovery({
    scope: bundle ? { kind: 'bundle', bundleId } : undefined,
    overview: references?.overview,
    checking: references?.checking ?? true,
    needed: savedGraph.unverifiedProjects.bundle > 0 || savedGraph.unverifiedProjects.connected > 0,
    projects,
    cache: references?.recoveryCache ?? EMPTY_RECOVERY_CACHE,
    refresh: references?.refresh ?? NO_REFRESH,
  });
  const onClose = () => {
    recovery.cancel();
    finishClose();
  };
  const recovered = useMemo(
    () => (recovery.sources.length ? overlayRecoveredReferences(saved, recovery.sources, projects) : saved),
    [saved, recovery.sources, projects],
  );
  const graph = useMemo(
    () =>
      recovered === saved ? savedGraph : buildBundleProjectConnections(bundleId, bundle ? projects : [], recovered),
    [bundleId, bundle, projects, recovered, saved, savedGraph],
  );
  const unverified = graph.unverifiedProjects;
  const [arrangement, setArrangement] = useState<{
    graph: typeof graph;
    layout?: ProjectConnectionsLayout;
    error?: boolean;
  }>();
  const [retry, setRetry] = useState(0);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [panning, setPanning] = useState(false);
  const pan = useRef<{ pointerId: number; x: number; y: number; left: number; top: number } | null>(null);
  const openingProject = useRef(false);
  const shell = useRef<HTMLDivElement>(null);
  const arrowId = useId().replace(/:/g, '');
  const stopPanning = (event: PointerEvent<HTMLDivElement>) => {
    if (pan.current?.pointerId !== event.pointerId) return;
    pan.current = null;
    setPanning(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };
  useEffect(() => {
    if (!graph.nodes.length) return;
    let current = true;
    let engine: LayoutEngine | undefined;
    const failed = () => {
      if (current) {
        engine?.terminateWorker();
        setArrangement({ graph, error: true });
      }
    };
    try {
      const text = document.createElement('canvas').getContext('2d');
      const fonts = {
        name: `700 13px ${shell.current ? getComputedStyle(shell.current).fontFamily : 'sans-serif'}`,
        path: CONNECTION_PATH_FONT,
      };
      engine = new ELK({
        workerFactory: () => {
          const worker = new Worker(layoutWorkerUrl);
          worker.addEventListener('error', failed);
          worker.addEventListener('messageerror', failed);
          return worker;
        },
      });
      void engine
        .layout(
          createProjectConnectionsLayoutInput(
            graph,
            text
              ? (value, kind) => {
                  text.font = fonts[kind];
                  return text.measureText(value).width;
                }
              : undefined,
          ),
        )
        .then((result) => {
          if (current) setArrangement({ graph, layout: readProjectConnectionsLayout(graph, result) });
        })
        .catch(failed);
    } catch {
      failed();
    }
    return () => {
      current = false;
      engine?.terminateWorker();
    };
  }, [graph, retry]);
  const layout = arrangement?.graph === graph ? arrangement.layout : undefined;
  useEffect(() => {
    // A redraw removes the captured element before React can receive lostpointercapture.
    pan.current = null;
    setPanning(false);
  }, [layout]);
  const failed = arrangement?.graph === graph && arrangement.error;
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const activeId = byId.has(focusedId ?? '') ? focusedId : byId.has(hoveredId ?? '') ? hoveredId : null;
  const neighbors = new Set([activeId]);
  for (const edge of graph.edges) {
    if (edge.from === activeId) neighbors.add(edge.to);
    if (edge.to === activeId) neighbors.add(edge.from);
  }
  return (
    <ModalDialog
      testId="bundle-project-connections-modal"
      label={`${bundle?.name ?? 'Bundle'}: project connections`}
      onClose={onClose}
      shouldReturnFocus={false}
      onCloseComplete={() => {
        // The outer focus lock is released after the exit callback.
        requestAnimationFrame(() => {
          if (!openingProject.current && returnFocusTo?.isConnected) returnFocusTo.focus({ preventScroll: true });
        });
      }}
    >
      <ModalBody>
        <div className="bundle-connections" ref={shell}>
          <div className="project-settings-modal-header-row">
            <h2 className="project-settings-modal-title workflow-reference-details-title">
              {bundle?.name ?? 'Bundle'}: project connections
            </h2>
            <button
              type="button"
              className="project-settings-close-button"
              aria-label="Close project connections"
              onClick={onClose}
            >
              ×
            </button>
          </div>
          {!bundle ? (
            <p role="status" className="connections-notice">
              This bundle is no longer available.
            </p>
          ) : !graph.nodes.length ? (
            <p className="connections-notice">This bundle has no projects yet.</p>
          ) : failed ? (
            <p role="alert" className="connections-notice">
              Could not arrange project connections.{' '}
              <button
                type="button"
                onClick={() => {
                  setArrangement(undefined);
                  setRetry((value) => value + 1);
                }}
              >
                Retry
              </button>
            </p>
          ) : !layout ? (
            <p role="status" className="connections-notice">
              Arranging project connections…
            </p>
          ) : (
            <div
              className={`connections-scroll${panning ? ' is-panning' : ''}`}
              aria-label="Project connections map"
              role="group"
              onPointerDown={(event) => {
                if (
                  event.pointerType !== 'mouse' ||
                  event.button !== 0 ||
                  (event.target instanceof Element && event.target.closest('button'))
                )
                  return;
                const scroll = event.currentTarget;
                pan.current = {
                  pointerId: event.pointerId,
                  x: event.clientX,
                  y: event.clientY,
                  left: scroll.scrollLeft,
                  top: scroll.scrollTop,
                };
                scroll.setPointerCapture(event.pointerId);
                setPanning(true);
                event.preventDefault();
              }}
              onPointerMove={(event) => {
                const start = pan.current;
                if (!start || start.pointerId !== event.pointerId) return;
                if (!(event.buttons & 1)) {
                  stopPanning(event);
                  return;
                }
                event.currentTarget.scrollLeft = start.left + start.x - event.clientX;
                event.currentTarget.scrollTop = start.top + start.y - event.clientY;
              }}
              onPointerUp={stopPanning}
              onPointerCancel={stopPanning}
              onLostPointerCapture={stopPanning}
            >
              <div className="connections-surface" style={{ width: layout.width, height: layout.height }}>
                <svg width={layout.width} height={layout.height} aria-hidden="true" className="connections-lines">
                  <defs>
                    {['normal', 'active', 'muted'].map((state) => (
                      <marker
                        key={state}
                        id={`${arrowId}-${state}`}
                        viewBox="0 0 10 10"
                        refX="9"
                        refY="5"
                        markerWidth="9"
                        markerHeight="9"
                        markerUnits="userSpaceOnUse"
                        orient="auto-start-reverse"
                      >
                        <path d="M 0 0 L 10 5 L 0 10 z" className={`connection-arrow ${state}`} />
                      </marker>
                    ))}
                  </defs>
                  {layout.groups.map((group) => (
                    <rect
                      key={group.id}
                      x={group.x}
                      y={group.y}
                      width={group.width}
                      height={group.height}
                      rx="12"
                      className={`connection-cluster ${group.id}`}
                    />
                  ))}
                  {layout.edges.flatMap((edge) => {
                    const state = !activeId
                      ? 'normal'
                      : edge.from === activeId || edge.to === activeId
                        ? 'active'
                        : 'muted';
                    return edge.sections.map((section, index) => (
                      <path
                        key={`${edge.from}:${edge.to}:${index}`}
                        data-connection-from={edge.from}
                        data-connection-to={edge.to}
                        d={section.points.map((point, i) => `${i ? 'L' : 'M'} ${point.x} ${point.y}`).join(' ')}
                        className={`connection-line ${state}`}
                        markerEnd={section.end ? `url(#${arrowId}-${state})` : undefined}
                      />
                    ));
                  })}
                </svg>
                {layout.groups.map((group) => (
                  <section
                    key={group.id}
                    aria-label={group.id === 'bundle' ? 'Bundle projects' : 'External projects'}
                    className={`connection-group ${group.id}`}
                    style={{ left: group.x, top: group.y, width: group.width, height: group.height }}
                  >
                    <h3>{group.id === 'bundle' ? 'Bundle projects' : 'External projects'}</h3>
                    {group.nodes.map((position) => {
                      const node = byId.get(position.id)!;
                      const path = !node.member ? getConnectionProjectPath(node) : null;
                      const status = node.project
                        ? getWorkflowProjectPublicationStatus(node.project, references)
                        : null;
                      return (
                        <button
                          key={node.id}
                          type="button"
                          data-project-node={node.id}
                          aria-label={`Open project ${node.name}`}
                          disabled={!node.project}
                          className={`connection-card ${node.member ? 'member' : ''}${node.id === activeId ? ' active' : ''}${activeId && !neighbors.has(node.id) ? ' muted' : ''}`}
                          style={{ left: position.x, top: position.y, width: position.width, height: position.height }}
                          onMouseEnter={() => setHoveredId(node.id)}
                          onMouseLeave={() => setHoveredId(null)}
                          onFocus={() => setFocusedId(node.id)}
                          onBlur={() => setFocusedId(null)}
                          onClick={() => {
                            if (node.project) {
                              openingProject.current = true;
                              recovery.cancel();
                              onOpen(node.project);
                            }
                          }}
                        >
                          <span className={`connection-publication ${status ?? 'unavailable'}`}>
                            {status ? getWorkflowProjectStatusLabel(status) : 'Unavailable'}
                          </span>
                          <strong>{node.name}</strong>
                          {path && (
                            <span
                              className="connection-card-path"
                              style={{ font: CONNECTION_PATH_FONT, lineHeight: `${CONNECTION_PATH_LINE_HEIGHT}px` }}
                            >
                              {path}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </section>
                ))}
              </div>
            </div>
          )}
          {bundle && (unverified.bundle > 0 || unverified.connected > 0) && (
            <>
              {unverified.bundle > 0 && (
                <p role="status" className="connections-notice">
                  References in {unverified.bundle} {unverified.bundle === 1 ? 'project' : 'projects'} in this bundle
                  could not be fully checked. Connections may be missing.
                </p>
              )}
              {unverified.connected > 0 && (
                <p role="status" className="connections-notice">
                  References in {unverified.connected} connected external{' '}
                  {unverified.connected === 1 ? 'project' : 'projects'} could not be fully checked. Connections may be
                  missing.
                </p>
              )}
              <WorkflowReferenceDiagnostics
                recovery={recovery}
                projects={projects}
                showDetails={false}
                showRecheck={false}
                onOpen={(project) => {
                  openingProject.current = true;
                  recovery.cancel();
                  onOpen(project);
                }}
              />
            </>
          )}
        </div>
      </ModalBody>
    </ModalDialog>
  );
}
