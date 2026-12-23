import type { ChartNode, NodeGraph, NodeId } from '@valerypopoff/rivet2-core';

type Ports = { inputs: readonly { id: string }[]; outputs: readonly { id: string }[] };
export type PortResolver = (id: NodeId) => Ports;
export type CardGeometry = { width: number; height: number; inputs: string[]; outputs: string[] };

// The editor reserves both header margins, the controls and, on calls,
// a link to the helper. Estimate uppercase text without depending on a DOM.
const TITLE_CHARACTER_WIDTH = 10;
const titleInset = (node: ChartNode) => 96 + (node.type === 'subGraph' ? 27 : 0);

function cardWidth(node: ChartNode) {
  const width = node.visualData.width;
  return width !== undefined && Number.isFinite(width) && width > 0 ? width : 230;
}

export function fitCreatedNodeTitle(node: ChartNode) {
  if (!node.title || node.type === 'comment' || node.type === 'dataBus') return;
  const title = node.title.trim().replace(/\s+/g, ' ').toUpperCase();
  // Leave room for the type and a short purpose. Allow longer words
  // but cap growth so a single identifier cannot stretch a whole rank.
  const columns = title.split(' ').reduce((size, word) => Math.max(size, word.length), Math.min(title.length, 20));
  const width = Math.min(360, titleInset(node) + columns * TITLE_CHARACTER_WIDTH);
  if (width > cardWidth(node)) node.visualData.width = width;
}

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
      const width = cardWidth(node);
      const titleLines = wrappedLines(node.title || node.type, width - titleInset(node), TITLE_CHARACTER_WIDTH);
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
  // These estimates include one title line and one port row. measureCards
  // adds the remaining rows from the configured ports, including unused ones.
  switch (node.type) {
    case 'graphInput':
    case 'graphOutput':
    case 'compare':
    case 'subGraph':
      return 134;
    case 'boolean':
      return 136;
    case 'ifElse':
    case 'if':
      return 84;
    case 'number':
      return 116;
    case 'code':
    case 'codeNew':
    case 'text': {
      const data = node.data as { text?: unknown; code?: unknown } | undefined;
      const text = node.type === 'text' ? data?.text : data?.code;
      const preview = typeof text === 'string' ? text.split(/\r?\n/, 15).join('\n') : '';
      return 116 + 18 * (Math.min(20, wrappedLines(preview, width - 32, 8)) - 1);
    }
    default:
      return 180;
  }
}
