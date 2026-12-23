import { css } from '@emotion/react';
import { useMemo, useRef, useState, type PointerEvent, type SVGProps } from 'react';
import type { GraphReview, ReviewKind } from '../features/graphBuilder/graphReview.js';
import { portY } from '../features/graphBuilder/graphGeometry.js';
import { getWirePath, getWirePathBounds, getWireSegments } from './nodeCanvas/wireGeometry.js';

const colors: Record<ReviewKind, string> = {
  added: 'var(--success-light)',
  removed: 'var(--error-light)',
  changed: 'var(--warning)',
  unchanged: 'var(--grey-lightish)',
};

function frame() {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  return {
    include(bounds: { left: number; right: number; top: number; bottom: number }) {
      left = Math.min(left, bounds.left);
      right = Math.max(right, bounds.right);
      top = Math.min(top, bounds.top);
      bottom = Math.max(bottom, bounds.bottom);
    },
    view() {
      return {
        x: (left + right) / 2,
        y: (top + bottom) / 2,
        width: Math.max(610, right - left + 100),
        height: Math.max(300, bottom - top + 100),
        zoom: 1,
      };
    },
  };
}

function layout(graph: GraphReview) {
  const nodes = graph.nodes.map((n) => ({
    ...n,
    width: n.geometry.width,
    height: n.geometry.height,
    inputs: new Map<string, number>(),
    outputs: new Map<string, number>(),
  }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    for (const id of n.geometry.inputs) n.inputs.set(id, 0);
    for (const id of n.geometry.outputs) n.outputs.set(id, 0);
  }
  // Give distinct connected ports their own anchors so parallel wires remain visible.
  for (const wire of graph.wires) {
    byId.get(wire.from)?.outputs.set(wire.outputId, 0);
    byId.get(wire.to)?.inputs.set(wire.inputId, 0);
  }
  const all = frame(),
    edits = frame();
  const focused = new Set(graph.nodes.filter((n) => n.change !== undefined).map((n) => n.id));
  for (const wire of graph.wires) {
    if (wire.change === undefined) continue;
    focused.add(wire.from);
    focused.add(wire.to);
  }
  for (const n of nodes) {
    for (const ports of [n.inputs, n.outputs]) {
      for (const id of ports.keys()) ports.set(id, portY(n.geometry, ports === n.inputs ? 'inputs' : 'outputs', id));
    }
    const box = { left: n.x, right: n.x + n.width, top: n.y, bottom: n.y + n.height };
    all.include(box);
    if (focused.has(n.id)) edits.include(box);
  }
  const wires = graph.wires.flatMap((wire) => {
    const from = byId.get(wire.from),
      to = byId.get(wire.to);
    if (!from || !to) return [];
    const points = {
      sx: from.x + from.width,
      sy: from.y + from.outputs.get(wire.outputId)!,
      ex: to.x,
      ey: to.y + to.inputs.get(wire.inputId)!,
    };
    const path = getWireSegments({
      start: { x: points.sx, y: points.sy },
      end: { x: points.ex, y: points.ey },
      bendPoint: wire.bendPoint,
    })
      .map(({ start, end }) => {
        const segment = { sx: start.x, sy: start.y, ex: end.x, ey: end.y };
        const bounds = getWirePathBounds(segment);
        all.include(bounds);
        if (wire.change !== undefined) edits.include(bounds);
        return getWirePath(segment);
      })
      .join(' ');
    return [{ ...wire, path, ...points }];
  });
  return {
    // A replacement can occupy the same position as a removed node.
    nodes: nodes.sort((a, b) => Number(b.kind === 'removed') - Number(a.kind === 'removed')),
    wires,
    all: all.view(),
    edits: nodes.some((n) => focused.has(n.id)) && focused.size < nodes.length ? edits.view() : undefined,
  };
}

const styles = css`
  flex: 1;
  min-height: 0;
  position: relative;
  overflow: hidden;
  background-color: var(--grey-darker);
  background-image: radial-gradient(var(--grey-darkish) 1px, transparent 1px);
  background-size: 18px 18px;
  svg {
    display: block;
    width: 100%;
    height: 100%;
    position: absolute;
    inset: 0;
    user-select: none;
    touch-action: none;
    cursor: grab;
  }
  svg:active {
    cursor: grabbing;
  }
  [role='button'] {
    cursor: pointer;
  }
  [role='button']:focus-visible rect,
  [role='button']:hover rect {
    stroke-width: 3px;
  }
  .graph-tools {
    display: flex;
    position: absolute;
    bottom: 12px;
    right: 12px;
    gap: 2px;
    border-radius: 6px;
    padding: 3px;
    background: var(--grey-darkest);
    border: 1px solid var(--surface-border);
  }
  button {
    padding: 5px 10px;
    color: var(--foreground);
    background: none;
    border: none;
    border-radius: 4px;
    cursor: pointer;
    font-size: var(--ui-font-size-sm);
  }
  button:hover {
    background: var(--grey-darkish);
  }
`;

// This is a diagram of the authored topology. Mounting the live canvas here
// would attach editing shortcuts and plugin node bodies to a private draft.
export function GraphBuilderReviewCanvas({
  graph,
  openChange,
}: {
  graph: GraphReview;
  openChange: (index: number) => void;
}) {
  const scene = useMemo(() => layout(graph), [graph]);
  const [view, setView] = useState(scene.edits ?? scene.all);
  const panned = useRef(false);
  const drag = useRef<{ x: number; y: number; start: typeof view; scale: number }>();
  if (!graph.nodes.length) return <div className="review-empty">This graph has no nodes.</div>;
  const w = view.width / view.zoom,
    h = view.height / view.zoom;
  const zoom = (factor: number) =>
    setView((prev) => ({ ...prev, zoom: Math.max(0.4, Math.min(prev.zoom * factor, 64)) }));
  function start(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return;
    panned.current = false;
    const svg = event.currentTarget;
    drag.current = { x: event.clientX, y: event.clientY, start: view, scale: svg.getScreenCTM()?.a || 1 };
    (event.target as Element).setPointerCapture(event.pointerId);
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    const origin = drag.current;
    if (!origin) return;
    const x = event.clientX - origin.x,
      y = event.clientY - origin.y;
    if (!panned.current && Math.abs(x) + Math.abs(y) <= 3) return;
    panned.current = true;
    setView({ ...origin.start, x: origin.start.x - x / origin.scale, y: origin.start.y - y / origin.scale });
  }
  function end() {
    drag.current = undefined;
  }
  function inspect(change: number | undefined, label: string): SVGProps<SVGGElement> {
    if (change === undefined) return {};
    return {
      role: 'button',
      tabIndex: 0,
      'aria-label': 'Inspect ' + label,
      onClick: (e) => {
        if (!panned.current || !e.detail) openChange(change);
      },
      onKeyDown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openChange(change);
        }
      },
    };
  }
  return (
    <div css={styles}>
      <svg
        aria-label="Graph overview"
        viewBox={[view.x - w / 2, view.y - h / 2, w, h].join(' ')}
        onPointerDown={start}
        onPointerMove={move}
        onPointerCancel={end}
        onPointerUp={end}
      >
        {scene.wires.map((wire, index) => (
          <g key={wire.key + ':' + index} style={{ color: colors[wire.kind] }} {...inspect(wire.change, wire.label)}>
            <title>
              {wire.label} · {wire.kind}
            </title>
            {wire.change !== undefined && <path d={wire.path} fill="none" stroke="transparent" strokeWidth={12} />}
            <path
              d={wire.path}
              fill="none"
              stroke="currentColor"
              strokeWidth={wire.kind === 'unchanged' ? 2 : 3}
              strokeDasharray={wire.kind === 'removed' ? '6 5' : undefined}
            />
            <path d={`M ${wire.ex - 14} ${wire.ey - 5} l 10 5 -10 5 Z`} fill="currentColor" />
          </g>
        ))}
        {scene.nodes.map((node) => {
          const max = Math.floor((node.width - 40) / 8);
          const label = node.title.length > max ? node.title.slice(0, max - 1) + '…' : node.title;
          return (
            <g
              key={node.id}
              transform={`translate(${node.x} ${node.y})`}
              opacity={node.disabled || node.kind === 'removed' ? 0.68 : 1}
              style={{ color: colors[node.kind] }}
              {...inspect(node.change, node.title)}
            >
              <title>
                {node.title} · {node.type} · {node.kind}
              </title>
              <rect
                width={node.width}
                height={node.height}
                rx={8}
                fill="var(--grey-darkest)"
                stroke="currentColor"
                strokeWidth={node.kind === 'unchanged' ? 1 : 2}
                strokeDasharray={node.kind === 'removed' ? '6 4' : undefined}
              />
              <text x={15} y={29} fontWeight="600" fontSize={14} fill="var(--foreground)">
                {label}
              </text>
              <text x={15} y={54} fontSize={12} fill="currentColor">
                {node.kind === 'unchanged' ? '' : node.kind + ' · '}
                {node.disabled ? 'disabled' : node.type.slice(0, Math.max(8, max - 5))}
              </text>
              {[node.inputs, node.outputs].map((ports, side) =>
                Array.from(ports, ([id, y]) => (
                  <circle
                    key={id}
                    cx={side * node.width}
                    cy={y}
                    r={4}
                    fill="var(--grey-darkest)"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <title>{id}</title>
                  </circle>
                )),
              )}
            </g>
          );
        })}
      </svg>
      <div className="graph-tools">
        <button type="button" aria-label="Zoom out" onClick={() => zoom(0.75)}>
          −
        </button>
        {scene.edits && (
          <button type="button" onClick={() => setView(scene.edits!)}>
            Focus edits
          </button>
        )}
        <button type="button" onClick={() => setView(scene.all)}>
          Fit
        </button>
        <button type="button" aria-label="Zoom in" onClick={() => zoom(4 / 3)}>
          +
        </button>
      </div>
    </div>
  );
}
