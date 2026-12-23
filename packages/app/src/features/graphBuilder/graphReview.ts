import type { ChartNode, NodeConnection, NodeGraph } from '@valerypopoff/rivet2-core';
import { measureCards, type CardSource, type CardGeometry } from './graphGeometry.js';
import deepEqual from 'fast-deep-equal';
import * as YAML from 'yaml';
import { graphBuilderConnectionKey, getChangedPaths } from '../../domain/graphBuilder/index.js';

export type ReviewKind = 'added' | 'removed' | 'changed' | 'unchanged';
export type ReviewChange = {
  label: string;
  removesProtectedSettings?: boolean;
  fields?: string[];
  kind: Exclude<ReviewKind, 'unchanged'>;
  before: string;
  after: string;
};
type ReviewItem = { kind: ReviewKind; change?: number };
export type ReviewNode = ReviewItem & {
  id: string;
  title: string;
  type: string;
  x: number;
  y: number;
  geometry: CardGeometry;
  disabled: boolean;
};
export type ReviewWire = ReviewItem & {
  key: string;
  from: string;
  to: string;
  outputId: string;
  inputId: string;
  label: string;
  bendPoint?: NodeConnection['bendPoint'];
};
export type GraphReview = {
  nodes: ReviewNode[];
  wires: ReviewWire[];
  changes: ReviewChange[];
};

function projectNode(node: ChartNode, item: ReviewItem, geometry: CardGeometry): ReviewNode {
  return {
    ...item,
    id: node.id,
    title: node.title || node.type,
    type: node.type,
    x: node.visualData.x,
    y: node.visualData.y,
    geometry,
    disabled: !!node.disabled,
  };
}

function projectWire(wire: NodeConnection, label: string, item: ReviewItem): ReviewWire {
  return {
    ...item,
    key: graphBuilderConnectionKey(wire),
    from: wire.outputNodeId,
    to: wire.inputNodeId,
    outputId: wire.outputId,
    inputId: wire.inputId,
    bendPoint: wire.bendPoint,
    label,
  };
}

export function currentGraphOverview(graph: NodeGraph): GraphReview {
  const { cards } = measureCards(graph);
  return {
    nodes: graph.nodes.map((n) => projectNode(n, { kind: 'unchanged' }, cards.get(n.id)!)),
    wires: graph.connections.map((w) => projectWire(w, w.outputId + ' → ' + w.inputId, { kind: 'unchanged' })),
    changes: [],
  };
}

function describe(value: unknown) {
  return value === undefined ? '' : YAML.stringify(value, null, { lineWidth: 0, sortMapEntries: true });
}

// The bounded policy delta can omit entire nodes. Compare the full redacted
// graphs here, including comments, visual settings, wire data and order.
export function compareReviewGraphs(
  before: NodeGraph,
  after: NodeGraph,
  basePorts?: CardSource,
  draftPorts?: CardSource,
): GraphReview {
  const { cards: oldCards } = measureCards(before, basePorts);
  const { cards } = measureCards(after, draftPorts);
  const changes: ReviewChange[] = [];
  function compare(label: string, left: unknown, right: unknown): ReviewItem {
    if (deepEqual(left, right)) return { kind: 'unchanged' };
    const kind = left === undefined ? 'added' : right === undefined ? 'removed' : 'changed';
    const fields = kind === 'changed' ? getChangedPaths(left, right) : undefined;
    const change = changes.push({ label, kind, fields, before: describe(left), after: describe(right) }) - 1;
    return { kind, change };
  }

  function compareItems<T, U>(
    original: T[],
    draft: T[],
    key: (item: T) => string,
    label: (item: T) => string,
    section: string,
    project: (item: T, label: string, change: ReviewItem) => U,
  ) {
    // A repair can remove one of several identical connections.
    function index(items: T[]) {
      const counts = new Map<string, number>();
      return new Map(
        items.map((item) => {
          const id = key(item);
          const occurrence = counts.get(id) ?? 0;
          counts.set(id, occurrence + 1);
          return [JSON.stringify([id, occurrence]), item];
        }),
      );
    }
    const left = index(original);
    const right = index(draft);
    const items = [...new Set([...right.keys(), ...left.keys()])].map((id) => {
      const item = right.get(id) ?? left.get(id)!;
      const name = label(item);
      return project(item, name, compare(name, left.get(id), right.get(id)));
    });
    compare(
      section + ' order',
      [...left.keys()].filter((id) => right.has(id)),
      [...right.keys()].filter((id) => left.has(id)),
    );
    return items;
  }

  const nodes = compareItems(
    before.nodes,
    after.nodes,
    (n) => n.id,
    (n) => (n.title || n.type) + ' · ' + n.id,
    'Node',
    (n, _, item) => projectNode(n, item, (cards.get(n.id) ?? oldCards.get(n.id))!),
  );
  const names = new Map(nodes.map((n) => [n.id, n.title]));
  const wires = compareItems<NodeConnection, ReviewWire>(
    before.connections,
    after.connections,
    graphBuilderConnectionKey,
    (w) =>
      (names.get(w.outputNodeId) ?? w.outputNodeId) +
      ' · ' +
      w.outputId +
      ' → ' +
      (names.get(w.inputNodeId) ?? w.inputNodeId) +
      ' · ' +
      w.inputId,
    'Connection',
    projectWire,
  );
  const rest = ({ nodes: _, connections: __, ...settings }: NodeGraph) => settings;
  compare('Graph settings', rest(before), rest(after));
  return { nodes, wires, changes };
}
