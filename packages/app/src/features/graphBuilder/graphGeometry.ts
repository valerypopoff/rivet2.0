import type { ChartNode, NodeGraph, NodeId } from '@valerypopoff/rivet2-core';

type Ports = { inputs: readonly { id: string }[]; outputs: readonly { id: string }[] };
export type PortResolver = (id: NodeId) => Ports;
export type CardGeometry = { width: number; height: number; inputs: string[]; outputs: string[] };

export function portY(card: CardGeometry, side: 'inputs' | 'outputs', id: string) {
  const first = card.height - 20 - 24 * (Math.max(1, card.inputs.length, card.outputs.length) - 1);
  return first + 24 * Math.max(0, card[side].indexOf(id));
}

// Estimate the editor card without mounting any node bodies. Include ports
// even when unconnected. Unresolvable nodes still reserve their wired rows.
export function measureCards(graph: NodeGraph, resolve?: PortResolver) {
  const ports = new Map(
    graph.nodes.map((node) => [node.id, { inputs: new Set<string>(), outputs: new Set<string>() }]),
  );
  if (resolve)
    for (const [id, rows] of ports) {
      try {
        const definitions = resolve(id);
        for (const { id } of definitions.inputs) rows.inputs.add(id);
        for (const { id } of definitions.outputs) rows.outputs.add(id);
      } catch {
        /* Validation reports unresolved ports independently. */
      }
    }
  for (const wire of graph.connections) {
    ports.get(wire.inputNodeId)?.inputs.add(wire.inputId);
    ports.get(wire.outputNodeId)?.outputs.add(wire.outputId);
  }
  return new Map(
    graph.nodes.map((node) => {
      const { inputs, outputs } = ports.get(node.id)!;
      const width =
        Number.isFinite(node.visualData.width) && (node.visualData.width ?? 0) > 0 ? node.visualData.width! : 230;
      const titleLines = wrappedLines(node.title || node.type, width - 66, 9);
      const rows = Math.max(1, inputs.size, outputs.size);
      const height = bodyHeight(node, width) + 22 * (titleLines - 1) + 24 * (rows - 1);
      return [node.id, { width, height, inputs: [...inputs], outputs: [...outputs] }];
    }),
  );
}

function wrappedLines(text: string, width: number, characterWidth: number) {
  const columns = Math.max(6, Math.floor(width / characterWidth));
  return text.split(/\r?\n/).reduce((count, line) => count + Math.max(1, Math.ceil(line.length / columns)), 0);
}

function bodyHeight(node: ChartNode, width: number) {
  switch (node.type) {
    case 'graphInput':
    case 'graphOutput':
      return 134;
    case 'compare':
      return 156;
    case 'ifElse':
    case 'if':
      return 90;
    case 'subGraph':
      return 158;
    case 'number':
      return 116;
    case 'text': {
      const text = (node.data as { text?: unknown })?.text;
      return 116 + 18 * (typeof text === 'string' ? Math.min(20, wrappedLines(text, width - 32, 8)) - 1 : 0);
    }
    default:
      return 180;
  }
}
