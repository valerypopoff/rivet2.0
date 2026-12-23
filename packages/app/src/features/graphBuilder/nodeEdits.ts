import {
  NODE_PREFAB_INSTANCE_TYPE,
  getCodeOutputFields,
  hasValidStoredOrderedPortIds,
  prepareCodeOutputEdit,
  type ChartNode,
  type CodeNewNode,
  type NodeConnection,
  type NodeGraph,
  type NodeRegistration,
  type PortId,
  type StringListPortBinding,
} from '@valerypopoff/rivet2-core';
import deepEqual from 'fast-deep-equal';
import {
  createEditableStringListRows,
  prepareStringListPortBindingEdit,
  reconcileEditableStringListRows,
  type EditableStringListRow,
} from '../../domain/graphEditing/stringListPortBinding.js';
import { generatedBuiltInHelp } from '../../graphBuilderAssets.js';

const outputMetadata = [
  'inferredOutputFields',
  'inferredOutputKeys',
  'inferredOutputRetiredFields',
  'inferredOutputLastValidCode',
] as const;

function prepareCode(
  previous: CodeNewNode | undefined,
  next: CodeNewNode,
  connections: NodeConnection[],
  original: NodeConnection[],
) {
  if (typeof next.data?.code !== 'string') throw new Error('Code requires JavaScript source in data.code.');
  const before = previous?.data;
  const changed = before && next.data.code !== before.code;
  const prepared = changed ? prepareCodeOutputEdit(before, { code: next.data.code }) : before;

  // YAML describes a complete replacement. Import only editor-owned identities
  // from the patch helper, without restoring unrelated removed data properties.
  for (const key of outputMetadata) {
    delete next.data[key];
    if (prepared && Object.hasOwn(prepared, key)) Object.assign(next.data, { [key]: prepared[key] });
  }

  if (!changed) return;
  // A configured template names fresh fields by key. The manual edit helper
  // allocates opaque IDs for them. Existing IDs always win, even on a rename.
  const reserved = new Set(getCodeOutputFields(before).map(({ id }) => id));
  // A dangling stored wire is not a request to recover an output by name.
  for (const wire of original) if (wire.outputNodeId === next.id) reserved.add(wire.outputId);
  const aliases = new Map<string, PortId>();
  for (const { id, key } of getCodeOutputFields(next.data)) {
    const alias = `field:${key}`;
    if (!reserved.has(alias) && alias !== id) aliases.set(alias, id as PortId);
  }
  for (const wire of connections) {
    if (wire.outputNodeId === next.id) wire.outputId = aliases.get(wire.outputId) ?? wire.outputId;
  }
}

const bindings = new Map(
  Object.entries(generatedBuiltInHelp.portBindings) as [
    string,
    { dataKey: string; portBinding: StringListPortBinding<ChartNode> }[],
  ][],
);

// These are derived by the editor, never writable as regular settings.
export function isGraphBuilderPortMetadata(type: string, key: string) {
  if (type === 'codeNew') return outputMetadata.some((field) => field === key);
  return bindings
    .get(type)
    ?.some(({ portBinding }) => portBinding.identity === 'stored-stable-id' && portBinding.idDataKey === key);
}

// Only host-generated IDs need positional references. Variadic inputs can
// change as wires are attached, so they always require exact names.
export function isGeneratedPort(node: ChartNode, side: 'input' | 'output', id: PortId): boolean {
  if (node.type === 'codeNew')
    return side === 'output' && getCodeOutputFields((node as CodeNewNode).data).some((field) => field.id === id);
  return (bindings.get(node.type) ?? []).some(({ portBinding }) => {
    if (portBinding.identity !== 'stored-stable-id') return false;
    const ids = (node.data as Record<string, unknown>)[portBinding.idDataKey];
    return (
      Array.isArray(ids) &&
      ids.some(
        (key) =>
          (side === portBinding.side && key === id) ||
          portBinding.companionBindings?.some(
            (b) => b.side === side && (b.prefix ?? '') + key + (b.suffix ?? '') === id,
          ),
      )
    );
  });
}

function listValues(value: unknown, key: string): string[] {
  // Legacy Code stores single input and output names as strings.
  if (typeof value === 'string' && (key === 'inputNames' || key === 'outputNames')) return [value];
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error(`data.${key} must be a list of strings.`);
  }
  return value;
}

// Unlike the list editor, a document has no UI row IDs. Match surviving
// values through moves, then recognize a single unambiguous rename.
function matchRows(previous: EditableStringListRow[], values: string[]) {
  if (previous.length === values.length && previous.filter((row, i) => row.value !== values[i]).length === 1) {
    return reconcileEditableStringListRows(previous, values);
  }
  const byValue = new Map<string, EditableStringListRow[]>();
  for (const row of [...previous].reverse()) {
    const group = byValue.get(row.value) ?? [];
    group.push(row);
    byValue.set(row.value, group);
  }
  const added: EditableStringListRow[] = [];
  const next = createEditableStringListRows(values).map((row) => {
    const match = byValue.get(row.value)?.pop();
    if (match) return match;
    added.push(row);
    return row;
  });
  const removed = [...byValue.values()].flat();
  if (added.length === 1 && removed.length === 1) added[0]!.uiId = removed[0]!.uiId;
  return next;
}

export function prepareGraphBuilderListEdits(
  previous: ChartNode | undefined,
  next: ChartNode,
  connections: NodeConnection[],
) {
  const before = previous?.data as Record<string, unknown> | undefined;
  const data = next.data as Record<string, unknown>;
  for (const { dataKey, portBinding } of bindings.get(next.type) ?? []) {
    const idsKey = portBinding.identity === 'stored-stable-id' ? String(portBinding.idDataKey) : undefined;
    if (!before) {
      const values = listValues(data[dataKey], dataKey);
      if (
        idsKey &&
        data[idsKey] !== undefined &&
        !hasValidStoredOrderedPortIds(values.length, data[idsKey] as string[])
      ) {
        throw new Error(`Use a configured template with matching ${dataKey} and ${idsKey}.`);
      }
      continue;
    }
    if (idsKey) {
      if (Object.hasOwn(before, idsKey)) data[idsKey] = before[idsKey];
      else delete data[idsKey];
    }
    if (deepEqual(before[dataKey], data[dataKey])) continue;
    const previousRows = createEditableStringListRows(listValues(before[dataKey], dataKey));
    const nextRows = matchRows(previousRows, listValues(data[dataKey], dataKey));
    const edit = prepareStringListPortBindingEdit({
      node: next,
      dataKey,
      portBinding,
      previousRows,
      nextRows,
      connections,
    });
    if (edit.nextConnections.length !== connections.length) {
      throw new Error(
        `A ${dataKey} edit removes a connected port. Rename one row at a time or explicitly remove the affected wires.`,
      );
    }
    next.data = edit.nextNode.data;
    connections = edit.nextConnections;
  }
  return connections;
}

function newNodeTitle(node: ChartNode, displayType: string): string {
  let name = node.title.trim();
  // Accept a bare purpose or a title copied from a template or earlier draft.
  const types = [displayType.toLowerCase(), node.type.toLowerCase()];
  const prefix = types.find((type) => name.toLowerCase().startsWith(type + ' - '));
  if (prefix) name = name.slice(prefix.length + 3).trim();
  else if (types.includes(name.toLowerCase())) name = '';

  if (!name && (node.type === 'graphInput' || node.type === 'graphOutput')) {
    const port = (node.data as { id?: unknown } | undefined)?.id;
    if (typeof port === 'string') name = port.trim();
  }
  return name ? `${displayType} - ${name}` : displayType;
}

/** Normalize only the private candidate. Scope and validation see all resulting wire changes. */
export function prepareGraphBuilderNodeEdits(
  previous: NodeGraph,
  candidate: NodeGraph,
  registry: Pick<NodeRegistration, 'getDynamicDisplayName'>,
): void {
  const byId = new Map(previous.nodes.map((node) => [node.id, node]));
  for (const node of candidate.nodes) {
    const old = byId.get(node.id);
    const before = old?.type === node.type ? old : undefined;
    if (!old && node.type !== NODE_PREFAB_INSTANCE_TYPE) {
      node.title = newNodeTitle(node, registry.getDynamicDisplayName(node.type));
    }
    if (node.type !== 'codeNew' && !bindings.has(node.type)) continue;
    const reconcile = (prior: ChartNode | undefined, next: ChartNode, wires: NodeConnection[]) => {
      if (prior && deepEqual(prior.data, next.data)) return wires;
      if (next.type !== 'codeNew') return prepareGraphBuilderListEdits(prior, next, wires);
      prepareCode(prior as CodeNewNode | undefined, next as CodeNewNode, wires, previous.connections);
      return wires;
    };
    candidate.connections = reconcile(before, node, candidate.connections);
    if (!node.variants?.length || deepEqual(before?.variants, node.variants)) continue;
    const variants = new Map(before?.variants?.map((variant) => [variant.id, variant]));
    for (const variant of node.variants) {
      const old = variants.get(variant.id);
      const next = { ...node, data: variant.data };
      reconcile(old && { ...node, data: old.data }, next, []);
      variant.data = next.data;
    }
  }
}
