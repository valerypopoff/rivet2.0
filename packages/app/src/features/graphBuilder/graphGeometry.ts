import { NODE_PREFAB_INSTANCE_TYPE, type ChartNode, type NodeGraph, type NodeId } from '@valerypopoff/rivet2-core';

type Ports = { inputs: readonly { id: string }[]; outputs: readonly { id: string }[] };
export type CardSource = {
  resolve(id: NodeId): Ports;
  effectiveNodesById?: Record<NodeId, ChartNode>;
};
export type CardGeometry = { width: number; height: number; inputs: string[]; outputs: string[] };

// Account for the fixed title controls in VisualNode, including the
// library badge. Estimate uppercase text without depending on a DOM.
const TITLE_CHARACTER_WIDTH = 10;
function titleInset(node: ChartNode, display = node) {
  const controls = Number(node.type === NODE_PREFAB_INSTANCE_TYPE) + Number(display.type === 'delegateFunctionCall');
  return 96 + controls * 30 + (display.type === 'subGraph' ? 27 : 0);
}

function cardWidth(node: ChartNode, display = node) {
  const width = node.visualData.width ?? display.visualData.width;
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
export function measureCards(graph: NodeGraph, source?: CardSource) {
  let incomplete = false;
  const ports = new Map(
    graph.nodes.map((node) => [node.id, { inputs: new Set<string>(), outputs: new Set<string>() }]),
  );
  if (source)
    for (const [id, rows] of ports) {
      try {
        const definitions = source.resolve(id);
        for (const { id } of definitions.inputs) rows.inputs.add(id);
        for (const { id } of definitions.outputs) rows.outputs.add(id);
      } catch {
        incomplete = true;
      }
    }
  for (const wire of graph.connections) {
    ports.get(wire.inputNodeId)?.inputs.add(wire.inputId);
    ports.get(wire.outputNodeId)?.outputs.add(wire.outputId);
  }
  const cards = new Map<NodeId, CardGeometry>();
  for (const node of graph.nodes) {
    const { inputs, outputs } = ports.get(node.id)!;
    // The canvas renders the library body at the instance's own position and width.
    const display = node.type === NODE_PREFAB_INSTANCE_TYPE ? source?.effectiveNodesById?.[node.id] ?? node : node;
    const width = cardWidth(node, display);
    const titleLines = headerLines(display.title || display.type, width - titleInset(node, display));
    const rows = Math.max(1, inputs.size, outputs.size);
    const height = bodyHeight(display, width) + 22 * (titleLines - 1) + 24 * (rows - 1);
    cards.set(node.id, { width, height, inputs: [...inputs], outputs: [...outputs] });
  }
  return { cards, incomplete };
}

// Headers wrap whole words before breaking an oversized token. Treating
// titles like fixed-width body text can put a port an entire row too high.
function headerLines(text: string, width: number) {
  const columns = Math.max(6, width / 10.5);
  let lines = 1,
    used = 0;
  for (const word of text.toUpperCase().split(/\s+/)) {
    let size = 0;
    for (const ch of word) size += /[I-]/.test(ch) ? 0.5 : /[MW]/.test(ch) ? 1.3 : 1;
    if (used && used + 0.5 + size > columns) {
      lines++;
      used = 0;
    }
    const extra = Math.max(0, Math.ceil(size / columns) - 1);
    lines += extra;
    used += (used ? 0.5 : 0) + size - extra * columns;
  }
  return lines;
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
