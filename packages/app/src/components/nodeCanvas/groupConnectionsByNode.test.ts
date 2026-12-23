import assert from 'node:assert/strict';
import test from 'node:test';
import type { NodeConnection, NodeId, PortId } from '@valerypopoff/rivet2-core';
import { groupConnectionsByNode } from './groupConnectionsByNode.js';

test('incident wires keep order and identity at both endpoints, including self-loops and prototype keys', () => {
  const wire = (from: string, to: string): NodeConnection => ({
    outputNodeId: from as NodeId,
    outputId: 'out' as PortId,
    inputNodeId: to as NodeId,
    inputId: 'in' as PortId,
  });
  const incoming = wire('source', 'constructor');
  const loop = wire('constructor', 'constructor');
  const outgoing = wire('constructor', '__proto__');
  const grouped = groupConnectionsByNode([outgoing, incoming, loop]);

  const shared = grouped[loop.inputNodeId]!;
  assert.equal(shared.length, 3);
  assert.equal(shared[0], outgoing);
  assert.equal(shared[1], incoming);
  assert.equal(shared[2], loop);
  assert.equal(grouped[incoming.outputNodeId]?.[0], incoming);
  assert.equal(grouped[outgoing.inputNodeId]?.[0], outgoing);
  assert.equal(grouped['toString' as NodeId], undefined);
});
