import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChartNode, NodeConnection, NodeGraph, NodeId, PortId } from '@valerypopoff/rivet2-core';
import { compareGraphLayout, layoutGraphBuilderCreatedNodes } from './deterministicGraphLayout.js';
import { measureCards, portY } from './graphGeometry.js';

function card(id: string, x = 0, y = 0): ChartNode {
  return { id: id as NodeId, type: 'ifElse', title: id, data: {}, visualData: { x, y, width: 230 } };
}

function wire(from: string, to: string, input = 'x'): NodeConnection {
  return {
    outputNodeId: from as NodeId,
    outputId: 'out' as PortId,
    inputNodeId: to as NodeId,
    inputId: input as PortId,
  };
}

const ports = { resolve: () => ({ inputs: [{ id: 'x' }], outputs: [{ id: 'out' }] }) };

function place(base: NodeGraph, graph: NodeGraph) {
  layoutGraphBuilderCreatedNodes(base, graph, ports);
  assert.deepEqual(graph.nodes.slice(0, base.nodes.length), base.nodes);
  assert.deepEqual(graph.connections.slice(0, base.connections.length), base.connections);
  assert.deepEqual(compareGraphLayout(base, graph, ports, ports), {
    overlaps: 0,
    obstructions: 0,
    backward: 0,
    incomplete: false,
  });
}

test('a cycle gets finite, nonoverlapping positions and reports the return path', () => {
  const base = { nodes: [], connections: [] };
  const cycle = {
    nodes: [card('a'), card('b'), card('c')],
    connections: [wire('a', 'b'), wire('b', 'c'), wire('c', 'a')],
  };
  layoutGraphBuilderCreatedNodes(base, cycle, ports);
  assert.ok(cycle.nodes.every(({ visualData: { x, y } }) => Number.isFinite(x) && Number.isFinite(y)));
  const layout = compareGraphLayout(base, cycle, ports, ports)!;
  assert.equal(layout.overlaps, 0);
  assert.ok(layout.backward > 0);
});

test('a branch clears the long bypass without moving the unrelated card and stays stable on replay', () => {
  const base: NodeGraph = { nodes: [], connections: [] };
  const draft = {
    nodes: ['a', 'b', 'c', 'd', 'e'].map((id) => card(id)),
    connections: [wire('b', 'c'), wire('b', 'd'), wire('c', 'd', 'y'), wire('b', 'e'), wire('d', 'e', 'y')],
  };
  // Routing each wire in isolation hides the b -> e bypass under d.
  place(base, draft);
  const [independent, source, first] = draft.nodes;
  assert.equal(independent!.visualData.y, 0);
  assert.ok(source!.visualData.y > 0 && source!.visualData.y < first!.visualData.y);
  const saved = structuredClone(draft);
  place(base, draft);
  assert.deepEqual(draft, saved);
});

test('inserting a consumer keeps existing curves clear and untouched, including manual bends', () => {
  for (const bend of [undefined, { x: 580, y: 70 }]) {
    const retained = wire('source', 'target');
    if (bend) retained.bendPoint = bend;
    const base = { nodes: [card('source'), card('target', 1000)], connections: [retained] };
    const draft = structuredClone(base);
    draft.nodes.push(card('new'));
    draft.connections.push(wire('source', 'new'));
    place(base, draft);
    const inserted = draft.nodes[2]!.visualData;
    assert.ok(inserted.x > 230 && inserted.x + inserted.width! < 1000);
  }
});

test('an insertion between the ends of a return wire only needs to clear its horizontal bridge', () => {
  const top = card('top');
  const bottom = card('bottom', 1000, 1200);
  const middle = bottom.visualData.y / 2;
  for (const y of [360, middle]) {
    const base = { nodes: [top, bottom, card('anchor', 0, y)], connections: [wire('bottom', 'top')] };
    const draft = structuredClone(base);
    const added = card('new');
    draft.nodes.push(added);
    draft.connections.push(wire('anchor', 'new'));
    place(base, draft);
    const { cards } = measureCards(draft, ports);
    const size = cards.get(added.id)!;
    const bridgeY =
      middle + (portY(cards.get(bottom.id)!, 'outputs', 'out') + portY(cards.get(top.id)!, 'inputs', 'x')) / 2;
    assert.ok(added.visualData.y + size.height < bridgeY || added.visualData.y > bridgeY);
    if (y !== middle) assert.equal(added.visualData.y, y);
    else assert.ok(Math.abs(added.visualData.y - y) < size.height);
  }
});

test('long spans cannot exhaust the search before a short blocked connection gets a turn', () => {
  const row = Array.from({ length: 160 }, (_, i) => card('blocker' + i, (i + 1) * 350));
  const short = [card('source', 0, 1800), card('obstacle', 350, 1800), card('target', 700, 1800)];
  const base: NodeGraph = { nodes: [card('start'), ...row, card('end', 161 * 350), ...short], connections: [] };
  const draft = structuredClone(base);
  draft.connections = Array.from({ length: 48 }, (_, i) => wire('start', 'end', 'in' + i));
  const last = wire('source', 'target');
  draft.connections.push(last);
  place(base, draft);
  assert.ok(last.bendPoint);
});

test('wide words can push a header onto another line before a fixed character count would', () => {
  const narrow = card('narrow');
  const wide = card('wide');
  narrow.title = 'IIIIII IIIIII';
  wide.title = 'WWWWWW WWWWWW';
  const { cards } = measureCards({ nodes: [narrow, wide], connections: [] }, ports);
  assert.ok(cards.get(wide.id)!.height > cards.get(narrow.id)!.height);
});
