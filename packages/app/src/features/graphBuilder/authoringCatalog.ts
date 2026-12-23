import {
  NODE_PREFAB_INSTANCE_TYPE,
  dataTypes,
  type BuiltInNodeType,
  type ChartNode,
  type GraphId,
  type NodeGraph,
  type NodeId,
  type NodePrefabId,
  type NodeRegistration,
  type Project,
  type ProjectId,
  type SubGraphNode,
} from '@valerypopoff/rivet2-core';
import {
  isEvaluationValueCompatibleWithDataType,
  isPortableEvaluationDataType,
} from '@valerypopoff/rivet2-evaluations';
import deepEqual from 'fast-deep-equal';
import { cloneDeep } from 'lodash-es';
import { generatedBuiltInHelp } from '../../graphBuilderAssets.js';
import {
  assertGraphBuilderAuthoringValue,
  compareGraphBuilderStrings,
  canonicalGraphBuilderAuthoringStringify,
  GRAPH_BUILDER_LIMITS,
  hashCanonicalGraphBuilderAuthoringValue,
  parsePortableJson,
  type GraphBuilderAuthoringProject,
  type PortableJsonObject,
  type PortableJsonValue,
} from '../../domain/graphBuilder/index.js';
import { createAddedNode } from '../../domain/graphEditing/nodeActions.js';
import { isGraphBuilderPortMetadata, prepareGraphBuilderListEdits } from './nodeEdits.js';
import { AI_ASSIST_GENERATOR_CHAT_NODE_TYPE } from '../../utils/aiAssistGeneratorPorts.js';
import { nodeSettingIssues } from './nodeSettings.js';
import { isGraphBuilderSecretFieldName } from './secretFields.js';

export type GraphBuilderAuthoringChoiceFamily = 'registered' | 'referenced-graph-alias' | 'node-prefab';

export type GraphBuilderAuthoringCapabilities = Readonly<{
  createWithDefaults: boolean;
  resolvePorts: boolean;
  configureSettings: boolean;
}>;

export type GraphBuilderSettingValueKind =
  | 'boolean'
  | 'number'
  | 'portable-json'
  | 'string'
  | 'string-array'
  | 'string-enum';

export type GraphBuilderSettingDescriptor = Readonly<{
  key: string;
  dataPath?: readonly string[];
  valueKind: GraphBuilderSettingValueKind;
  description: string;
  allowedValues?: readonly string[];
  min?: number;
  max?: number;
}>;

export type GraphBuilderNodeAuthoringAdapter = Readonly<{
  aliases?: readonly string[];
  description?: string;
  settings?: readonly GraphBuilderSettingDescriptor[];
  applySettings?: (input: {
    node: ChartNode;
    settings: PortableJsonObject;
    project: GraphBuilderAuthoringProject;
  }) => ChartNode;
}>;

export type GraphBuilderAuthoringCatalogEntry = Readonly<{
  authoringChoiceId: string;
  family: GraphBuilderAuthoringChoiceFamily;
  nodeType: string;
  displayName: string;
  description: string;
  aliases: readonly string[];
  capabilities: GraphBuilderAuthoringCapabilities;
  settings: readonly GraphBuilderSettingDescriptor[];
  usage?: string;
  safeDefaults?: PortableJsonObject;
  referencedProjectId?: string;
  referencedGraphId?: string;
  nodePrefabId?: string;
}>;

export type CreateGraphBuilderAuthoringCatalogOptions = {
  registry: NodeRegistration<any, any>;
  project: GraphBuilderAuthoringProject;
  referencedProjects: Record<ProjectId, Project>;
  safeSettingsAdapters?: Readonly<Record<string, GraphBuilderNodeAuthoringAdapter>>;
  authoringPreferences?: Readonly<{
    applyDefaultNodeColors: boolean;
  }>;
};

const SETTING_VALUE_KINDS = new Set<GraphBuilderSettingValueKind>([
  'boolean',
  'number',
  'portable-json',
  'string',
  'string-array',
  'string-enum',
]);

const BUILT_IN_DESCRIPTIONS: Readonly<Record<string, string>> = {
  array: 'Collects variadic inputs into an array.',
  boolean: 'Provides or converts a boolean value.',
  comment: 'Adds a non-executing Markdown note to the graph.',
  dataBus: 'Shares independent values through a compact topology rail without executing as a relay node.',
  expression: 'Evaluates a JavaScript expression with interpolation inputs.',
  externalCall: 'Calls a host-provided external function.',
  gptFunction: 'Declares a tool that an LLM Chat node can call.',
  graphInput: 'Declares one input at the graph boundary.',
  graphOutput: 'Declares one output at the graph boundary.',
  delegateFunctionCall: 'Delegates LLM tool calls to matching handler subgraphs or host external calls.',
  llmChatV2: 'Runs a provider-neutral LLM chat request with optional tool calling and continuation.',
  loopUntil: 'Runs another graph repeatedly until its configured stop condition is met.',
  number: 'Provides or converts a numeric value.',
  object: 'Builds an object from a JSON template and interpolation inputs.',
  passthrough: 'Passes variadic values through without changing them.',
  prompt: 'Builds one structured chat message.',
  randomNumber: 'Outputs a random number between configured minimum and maximum values.',
  subGraph: 'Runs another graph in the current project.',
  text: 'Builds text from a template and interpolation inputs.',
};

function ownRecordValue<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  if (!Object.hasOwn(record, key)) {
    return undefined;
  }
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  if (!descriptor || descriptor.get || descriptor.set) {
    throw new Error(`Graph Builder record entry "${key}" must be a data property.`);
  }
  return descriptor.value as T;
}

function getBuiltInDescription(nodeType: string): string {
  return (
    ownRecordValue(BUILT_IN_DESCRIPTIONS, nodeType) ??
    ownRecordValue(generatedBuiltInHelp.descriptions as Readonly<Record<string, string>>, nodeType) ??
    ''
  );
}

// Only facts a fresh control or port list cannot explain. Keep runtime-specific
// requirements with the relevant template instead of growing the system prompt.
const jsRuntime = 'Use Node execution for require or process. Browser execution provides fetch, console and Rivet.';
const nativeFiles = 'Requires a host with a native file API and access to the requested path.';
const mcpRuntime = 'Requires Node execution and a configured MCP server. Use an existing server ID.';
const datasets = 'Requires a host dataset provider.';
const usage: Partial<Record<BuiltInNodeType, string>> = {
  codeNew: `${jsRuntime} The source "return { count: {{items}}.length }" exposes the whole result on output and a separate count port. Preserve existing field IDs on rename.`,
  code: `${jsRuntime} Legacy Code takes typed inputs and returns typed outputs, e.g. return { output1: inputs.input1 }.`,
  expression: jsRuntime,
  jsMap: `${jsRuntime} Write the callback body with item, index and array, e.g. return item.name`,
  jsFilter: `${jsRuntime} Return a predicate using item, index and array, e.g. return item.score > {{threshold}}`,
  appendToDataset: datasets,
  createDataset: datasets,
  datasetNearestNeighbors: datasets,
  getAllDatasets: datasets,
  getDatasetRow: datasets,
  loadDataset: datasets,
  replaceDataset: datasets,
  classifierEvaluate:
    'Select Node execution for providers without browser support. Profile mode requires a classifier profile input.',
  httpCall: 'Browser requests are subject to CORS. Use Node execution when the origin is blocked.',
  mcpDiscovery: mcpRuntime,
  mcpGetPrompt: mcpRuntime,
  mcpToolCall: mcpRuntime,
  readDirectory: nativeFiles,
  readFile: nativeFiles,
  readAllFiles: nativeFiles,
  playAudio: 'Requires a host audio provider.',
  externalCall: 'The host must register the named function.',
  recordWorkflowEvent:
    'Requires Rivet Server Node execution with event recording enabled. Check recorded for logging failures.',
  queryWorkflowEvents:
    'Requires the Rivet Server Node executor. Set query to JSON text, e.g. {"last":{"amount":24,"unit":"hours"}}. With useQueryInput, connect an object instead. Follow nextQuery while hasMore is true.',
  subGraph:
    'Use boundary port IDs, which may differ from titles. Wires take precedence over inputData. An unbound input inherits the helper default.',
  loopUntil:
    'Choose an existing targetGraph and a positive integer maxIterations. For inputEqual, set inputToCheck to a target output name and targetValue to its stopping value, e.g. "done".',
  llmChatV2:
    'Profile mode requires an llmProfile input. For automatic tool use enable useToolCalling and autoContinueToolCalls, connect tools and set a positive maxToolRounds. Leave credentials to the host.',
  delegateFunctionCall:
    'Use autoDelegate with matching handler graphs. passthroughErrors requires fallBackToExternalCall.',
  destructure:
    'Each JSONPath (e.g. $.customer.name) creates one output. Use the returned port ID, which is independent of the path text.',
};

const editorControls = new Map(
  Object.entries(generatedBuiltInHelp.settings).map(([type, controls]) => {
    const descriptors = (controls as GraphBuilderSettingDescriptor[]).map((descriptor) => {
      validateDescriptor(descriptor);
      return freezeSettingDescriptor(descriptor);
    });
    return [type, descriptors] as const;
  }),
);

function builtInTemplateHelp(
  nodeType: string,
  settings: readonly GraphBuilderSettingDescriptor[],
  project: GraphBuilderAuthoringProject,
) {
  const controls = editorControls.get(nodeType) ?? [];
  const extra = controls.filter((control) => !settings.some(({ key }) => key === control.key));
  if (nodeType === 'cron' || nodeType === 'graphReference') {
    extra.push(
      setting(nodeType === 'cron' ? 'targetGraph' : 'graphId', 'string-enum', 'Existing project graph ID.', {
        allowedValues: Object.keys(project.graphs).sort(),
      }),
    );
  }
  const guidance = ownRecordValue(usage, nodeType);
  return {
    settings: [...settings, ...extra],
    ...(guidance ? { usage: guidance } : {}),
  };
}

function setting(
  key: string,
  valueKind: GraphBuilderSettingValueKind,
  description: string,
  options: {
    allowedValues?: readonly string[];
    dataPath?: readonly string[];
  } = {},
): GraphBuilderSettingDescriptor {
  return Object.freeze({
    key,
    valueKind,
    description,
    ...(options.allowedValues ? { allowedValues: Object.freeze([...options.allowedValues]) } : {}),
    ...(options.dataPath ? { dataPath: Object.freeze([...options.dataPath]) } : {}),
  });
}

const STATIC_BUILT_IN_SETTINGS: Readonly<Record<string, readonly GraphBuilderSettingDescriptor[]>> = {
  array: [
    setting('flatten', 'boolean', 'Flatten array-valued inputs by one level.'),
    setting('flattenDeep', 'boolean', 'Recursively flatten nested arrays.'),
  ],
  boolean: [
    setting('value', 'boolean', 'The constant boolean value.'),
    setting('useValueInput', 'boolean', 'Read the value from an input port.'),
  ],
  comment: [setting('text', 'string', 'Markdown note text.')],
  codeNew: [setting('code', 'string', 'JavaScript source. Use {{name}} for dynamic inputs and return one value.')],
  expression: [setting('expression', 'string', 'JavaScript expression. Use {{name}} for dynamic inputs.')],
  externalCall: [
    setting('functionName', 'string', 'Host external-function name.'),
    setting('useFunctionNameInput', 'boolean', 'Read the function name from an input.'),
    setting('useErrorOutput', 'boolean', 'Expose an error output instead of failing immediately.'),
  ],
  gptFunction: [
    setting('name', 'string', 'Tool name exposed to the language model.'),
    setting('description', 'string', 'Tool description exposed to the language model.'),
    setting('schema', 'string', 'JSON Schema for the tool arguments.'),
    setting('strict', 'boolean', 'Request strict tool-argument validation.'),
    setting('resultHandling', 'string-enum', 'How the tool result is handled.', {
      allowedValues: ['continue', 'return-direct'],
    }),
    setting('useNameInput', 'boolean', 'Read the tool name from an input.'),
    setting('useDescriptionInput', 'boolean', 'Read the tool description from an input.'),
    setting('useSchemaInput', 'boolean', 'Read the argument schema from an input.'),
  ],
  graphInput: [
    setting('id', 'string', 'Stable graph input identifier.'),
    setting('dataType', 'string-enum', 'Graph input data type.', { allowedValues: dataTypes }),
    setting(
      'defaultValue',
      'portable-json',
      'Raw JSON default matching dataType, e.g. 10 for number. Omit the {type, value} wrapper.',
    ),
    setting('useDefaultValueInput', 'boolean', 'Read the default value from an input port.'),
  ],
  graphOutput: [
    setting('id', 'string', 'Stable graph output identifier.'),
    setting('dataType', 'string-enum', 'Graph output data type.', { allowedValues: dataTypes }),
  ],
  number: [
    setting('value', 'number', 'The constant numeric value.'),
    setting('useValueInput', 'boolean', 'Read the value from an input port.'),
    setting('round', 'boolean', 'Round the output.'),
    setting('roundTo', 'number', 'Number of decimal places used for rounding.'),
  ],
  object: [setting('jsonTemplate', 'string', 'JSON template. Use {{name}} for dynamic inputs.')],
  dataBus: [],
  passthrough: [],
  prompt: [
    setting('type', 'string-enum', 'Chat message role.', {
      allowedValues: ['system', 'developer', 'user', 'assistant', 'function'],
    }),
    setting('promptText', 'string', 'Message template. Use {{name}} for dynamic inputs.'),
    setting('name', 'string', 'Optional message name or tool-call ID.'),
    setting('useTypeInput', 'boolean', 'Read the message role from an input.'),
    setting('useNameInput', 'boolean', 'Read the name from an input.'),
    setting('enableFunctionCall', 'boolean', 'Expose the function-call input.'),
    setting('computeTokenCount', 'boolean', 'Expose the token-count output.'),
    setting('isCacheBreakpoint', 'boolean', 'Mark this message as a provider cache breakpoint.'),
    setting('useIsCacheBreakpointInput', 'boolean', 'Read the cache-breakpoint flag from an input.'),
  ],
  text: [
    setting('text', 'string', 'Text template. Use {{name}} for dynamic inputs.'),
    setting('normalizeLineEndings', 'boolean', 'Normalize line endings to LF.'),
  ],
};

function assertSafePath(path: readonly string[]): void {
  if (path.length === 0 || path.some((segment) => segment.length === 0 || isGraphBuilderSecretFieldName(segment))) {
    throw new Error(`Unsafe Graph Builder setting path: ${path.join('.') || '(empty)'}`);
  }
  if (path.some((segment) => segment === '__proto__' || segment === 'prototype' || segment === 'constructor')) {
    throw new Error(`Dangerous Graph Builder setting path: ${path.join('.')}`);
  }
}

function redactSecretKeys(value: PortableJsonValue): PortableJsonValue {
  if (Array.isArray(value)) {
    return value.map(redactSecretKeys);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }

  const output = Object.create(null) as PortableJsonObject;
  for (const [key, child] of Object.entries(value)) {
    if (!isGraphBuilderSecretFieldName(key)) {
      output[key] = redactSecretKeys(child);
    }
  }
  return output;
}

function containsSecretKey(value: PortableJsonValue): boolean {
  if (Array.isArray(value)) {
    return value.some(containsSecretKey);
  }
  if (value === null || typeof value !== 'object') {
    return false;
  }
  return Object.entries(value).some(([key, child]) => isGraphBuilderSecretFieldName(key) || containsSecretKey(child));
}

function getPathValue(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const segment of path) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function setPathValue(target: Record<string, unknown>, path: readonly string[], value: PortableJsonValue): void {
  let current = target;
  path.forEach((segment, index) => {
    if (index === path.length - 1) {
      current[segment] = cloneDeep(value);
      return;
    }
    const existing = current[segment];
    if (existing === undefined) current[segment] = Object.create(null);
    else if (existing === null || typeof existing !== 'object' || Array.isArray(existing))
      throw new Error('A setting cannot replace an unrelated parent value.');
    current = current[segment] as Record<string, unknown>;
  });
}

function deletePathValue(target: Record<string, unknown>, path: readonly string[]): void {
  let current = target;
  for (let index = 0; index < path.length - 1; index++) {
    const next = current[path[index]!];
    if (next === null || typeof next !== 'object' || Array.isArray(next)) {
      return;
    }
    current = next as Record<string, unknown>;
  }
  delete current[path[path.length - 1]!];
}

// Only host-authored diagnostics can cross the adapter boundary.
export class GraphBuilderSettingError extends Error {}

function validateSettingValue(descriptor: GraphBuilderSettingDescriptor, value: PortableJsonValue): PortableJsonValue {
  switch (descriptor.valueKind) {
    case 'boolean':
      if (typeof value !== 'boolean') {
        throw new GraphBuilderSettingError(`Setting "${descriptor.key}" must be a boolean.`);
      }
      return value;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
        throw new GraphBuilderSettingError(`Setting "${descriptor.key}" must be a finite safe number.`);
      }
      if (
        (descriptor.min !== undefined && value < descriptor.min) ||
        (descriptor.max !== undefined && value > descriptor.max)
      ) {
        throw new GraphBuilderSettingError(`Setting "${descriptor.key}" is outside its editor range.`);
      }
      return value;
    case 'string':
      if (typeof value !== 'string') {
        throw new GraphBuilderSettingError(`Setting "${descriptor.key}" must be a string.`);
      }
      return value;
    case 'string-array':
      if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
        throw new GraphBuilderSettingError(`Setting "${descriptor.key}" must be an array of strings.`);
      }
      return value;
    case 'string-enum':
      if (typeof value !== 'string' || !descriptor.allowedValues?.includes(value)) {
        throw new GraphBuilderSettingError(
          `Setting "${descriptor.key}" must be one of the choices in the configured template.`,
        );
      }
      return value;
    case 'portable-json': {
      const portable = parsePortableJson(value);
      if (containsSecretKey(portable)) {
        throw new GraphBuilderSettingError(`Setting "${descriptor.key}" contains a secret-like field name.`);
      }
      return portable;
    }
  }
}

function validateDescriptor(descriptor: GraphBuilderSettingDescriptor): void {
  if (
    descriptor === null ||
    typeof descriptor !== 'object' ||
    Array.isArray(descriptor) ||
    !Object.hasOwn(descriptor, 'key') ||
    !Object.hasOwn(descriptor, 'valueKind') ||
    !Object.hasOwn(descriptor, 'description')
  ) {
    throw new Error('Graph Builder setting descriptor is malformed.');
  }
  const dataPath = Object.hasOwn(descriptor, 'dataPath') ? descriptor.dataPath : undefined;
  const allowedValues = Object.hasOwn(descriptor, 'allowedValues') ? descriptor.allowedValues : undefined;
  if (
    typeof descriptor.key !== 'string' ||
    descriptor.key.length === 0 ||
    descriptor.key.trim() !== descriptor.key ||
    typeof descriptor.description !== 'string' ||
    !SETTING_VALUE_KINDS.has(descriptor.valueKind) ||
    (dataPath !== undefined &&
      (!Array.isArray(dataPath) || !dataPath.every((segment) => typeof segment === 'string'))) ||
    (allowedValues !== undefined &&
      (!Array.isArray(allowedValues) || !allowedValues.every((value) => typeof value === 'string')))
  ) {
    throw new Error('Graph Builder setting descriptor is malformed.');
  }
  if (isGraphBuilderSecretFieldName(descriptor.key)) {
    throw new Error(`Secret-like Graph Builder setting "${descriptor.key}" cannot be exposed.`);
  }
  for (const key of ['min', 'max'] as const) {
    if (Object.hasOwn(descriptor, key) && (descriptor.valueKind !== 'number' || !Number.isFinite(descriptor[key]))) {
      throw new Error(`Invalid ${key} for Graph Builder setting "${descriptor.key}".`);
    }
  }
  if (descriptor.min !== undefined && descriptor.max !== undefined && descriptor.min > descriptor.max) {
    throw new Error(`Invalid range for Graph Builder setting "${descriptor.key}".`);
  }
  const path = dataPath ?? [descriptor.key];
  assertSafePath(path);
  if (descriptor.valueKind === 'string-enum' && (!allowedValues || allowedValues.length === 0)) {
    throw new Error(`Enum setting "${descriptor.key}" has no allowed values.`);
  }
  if (
    allowedValues &&
    (descriptor.valueKind !== 'string-enum' || new Set(allowedValues).size !== allowedValues.length)
  ) {
    throw new Error(`Setting "${descriptor.key}" has invalid or duplicate enum values.`);
  }
}

function freezeSettingDescriptor(descriptor: GraphBuilderSettingDescriptor): GraphBuilderSettingDescriptor {
  const allowedValues = Object.hasOwn(descriptor, 'allowedValues') ? descriptor.allowedValues : undefined;
  const dataPath = Object.hasOwn(descriptor, 'dataPath') ? descriptor.dataPath : undefined;
  return Object.freeze({
    key: descriptor.key,
    valueKind: descriptor.valueKind,
    description: descriptor.description,
    ...(allowedValues ? { allowedValues: Object.freeze([...allowedValues]) } : {}),
    ...(Object.hasOwn(descriptor, 'min') ? { min: descriptor.min } : {}),
    ...(Object.hasOwn(descriptor, 'max') ? { max: descriptor.max } : {}),
    ...(dataPath ? { dataPath: Object.freeze([...dataPath]) } : {}),
  });
}

function ownAdapterProperty<K extends keyof GraphBuilderNodeAuthoringAdapter>(
  adapter: GraphBuilderNodeAuthoringAdapter | undefined,
  key: K,
): GraphBuilderNodeAuthoringAdapter[K] | undefined {
  if (adapter === undefined || !Object.hasOwn(adapter, key)) {
    return undefined;
  }
  const descriptor = Object.getOwnPropertyDescriptor(adapter, key);
  if (!descriptor || descriptor.get || descriptor.set) {
    throw new Error(`Graph Builder authoring adapter property "${key}" must be a data property.`);
  }
  return descriptor.value as GraphBuilderNodeAuthoringAdapter[K];
}

function normalizeAdapter(adapter: GraphBuilderNodeAuthoringAdapter | undefined): GraphBuilderNodeAuthoringAdapter {
  if (adapter !== undefined && (adapter === null || typeof adapter !== 'object' || Array.isArray(adapter))) {
    throw new Error('Graph Builder authoring adapter must be an object.');
  }
  const description = ownAdapterProperty(adapter, 'description');
  const aliases = ownAdapterProperty(adapter, 'aliases');
  const adapterSettings = ownAdapterProperty(adapter, 'settings');
  const applySettings = ownAdapterProperty(adapter, 'applySettings');
  if (aliases !== undefined) {
    try {
      assertGraphBuilderAuthoringValue(aliases);
    } catch (cause) {
      throw new Error('Graph Builder authoring adapter contract is malformed.', { cause });
    }
  }
  if (adapterSettings !== undefined) {
    try {
      assertGraphBuilderAuthoringValue(adapterSettings);
    } catch (cause) {
      throw new Error('Graph Builder setting descriptor is malformed.', { cause });
    }
  }
  if (
    (description !== undefined && typeof description !== 'string') ||
    (aliases !== undefined &&
      (!Array.isArray(aliases) ||
        !aliases.every((alias) => typeof alias === 'string' && alias.length > 0 && alias.trim() === alias) ||
        new Set(aliases).size !== aliases.length)) ||
    (adapterSettings !== undefined && !Array.isArray(adapterSettings)) ||
    (applySettings !== undefined && typeof applySettings !== 'function')
  ) {
    throw new Error('Graph Builder authoring adapter contract is malformed.');
  }
  const settings = [...(adapterSettings ?? [])];
  const keys = new Set<string>();
  for (const descriptor of settings) {
    validateDescriptor(descriptor);
    if (keys.has(descriptor.key)) {
      throw new Error(`Duplicate Graph Builder setting descriptor "${descriptor.key}".`);
    }
    keys.add(descriptor.key);
  }
  return Object.freeze({
    ...(description === undefined ? {} : { description }),
    aliases: Object.freeze([...(aliases ?? [])]),
    settings: Object.freeze(settings.map(freezeSettingDescriptor)),
    ...(applySettings === undefined ? {} : { applySettings }),
  });
}

function delegateConfigurationState(node: ChartNode): unknown[] {
  return [node.data, ...(node.variants ?? []).map((variant) => variant.data)];
}

function getDelegateFunctionCallConfigurationError(node: ChartNode): string | undefined {
  for (const [index, value] of delegateConfigurationState(node).entries()) {
    const location = index === 0 ? 'base settings' : `variant ${index} settings`;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return `Delegate Tool Call ${location} must be an object.`;
    }
    const data = value as {
      autoDelegate?: unknown;
      fallBackToExternalCall?: unknown;
      passthroughErrors?: unknown;
    };
    if (data.autoDelegate !== true) {
      return `Delegate Tool Call ${location} must use Auto Delegate mode; manual handler maps remain outside the Graph Builder authoring surface.`;
    }
    if (data.fallBackToExternalCall !== undefined && typeof data.fallBackToExternalCall !== 'boolean') {
      return `Delegate Tool Call ${location} must use a boolean external-call fallback setting.`;
    }
    if (data.passthroughErrors !== undefined && typeof data.passthroughErrors !== 'boolean') {
      return `Delegate Tool Call ${location} must use a boolean passthrough-errors setting.`;
    }
    if (data.passthroughErrors === true && data.fallBackToExternalCall !== true) {
      return `Delegate Tool Call ${location} can pass through errors only when external-call fallback is enabled.`;
    }
  }
  return undefined;
}

function createBuiltInAdapter(
  nodeType: string,
  project: GraphBuilderAuthoringProject,
): GraphBuilderNodeAuthoringAdapter {
  if (nodeType === 'code') {
    return normalizeAdapter({
      description: getBuiltInDescription(nodeType),
      settings: [
        setting(
          'code',
          'string',
          'JavaScript source. Read typed values from inputs and return an object of typed named outputs.',
        ),
        setting('inputNames', 'string-array', 'Names of the legacy Code inputs.'),
        setting('outputNames', 'string-array', 'Names of the legacy Code outputs.'),
      ],
    });
  }

  if (nodeType === 'delegateFunctionCall') {
    return normalizeAdapter({
      description: BUILT_IN_DESCRIPTIONS.delegateFunctionCall,
      settings: [
        setting(
          'autoDelegate',
          'boolean',
          'Automatically resolve tool names to existing handler subgraphs. Manual handler-map authoring is not supported in the first release.',
        ),
        setting(
          'fallBackToExternalCall',
          'boolean',
          'Try a host external call when no matching handler subgraph exists.',
        ),
        setting(
          'passthroughErrors',
          'boolean',
          'Return external-call failures as tool results instead of failing delegation.',
        ),
      ],
      applySettings: ({ node, settings }) => {
        const nextNode = cloneDeep(node);
        Object.assign(nextNode.data as Record<string, unknown>, settings);
        const configurationError = getDelegateFunctionCallConfigurationError(nextNode);
        if (configurationError) {
          throw new Error(configurationError);
        }
        return nextNode;
      },
    });
  }

  if (nodeType === 'llmChatV2') {
    return normalizeAdapter({
      description: BUILT_IN_DESCRIPTIONS.llmChatV2,
      settings: [
        setting('useToolCalling', 'boolean', 'Expose the Tools input and Tool Calls output.'),
        setting(
          'autoContinueToolCalls',
          'boolean',
          'Run declared tools and continue the LLM conversation until it produces a normal response.',
        ),
        setting('parallelToolCalls', 'boolean', 'Allow the provider to request multiple tools in one model round.'),
        setting('maxToolRounds', 'number', 'Maximum positive integer count of auto-continuation rounds.'),
      ],
    });
  }

  if (nodeType === 'loopUntil') {
    return normalizeAdapter({
      description: BUILT_IN_DESCRIPTIONS.loopUntil,
      settings: [
        setting('targetGraph', 'string-enum', 'Existing project graph to execute on every iteration.', {
          allowedValues: Object.keys(project.graphs).sort(),
        }),
        setting('conditionType', 'string-enum', 'Condition that ends the loop.', {
          allowedValues: ['allOutputsSet', 'inputEqual'],
        }),
        setting(
          'maxIterations',
          'number',
          'Required positive safe-integer iteration limit for Graph Builder-authored loops.',
        ),
        setting('inputToCheck', 'string', 'Output name to compare when conditionType is inputEqual.'),
        setting('targetValue', 'string', 'String value that ends an inputEqual loop.'),
      ],
    });
  }

  if (nodeType === 'subGraph') {
    return normalizeAdapter({
      description: BUILT_IN_DESCRIPTIONS.subGraph,
      settings: [
        setting('graphId', 'string-enum', 'Graph to execute.', {
          allowedValues: Object.keys(project.graphs).sort(),
        }),
        setting(
          'inputData',
          'portable-json',
          'Explicit arguments by input port ID, e.g. {"limit":{"type":"number","value":10}}. Updates preserve other arguments.',
        ),
        setting('useErrorOutput', 'boolean', 'Expose an error output.'),
        setting(
          'skipUnusedOutputs',
          'boolean',
          'Only run branches needed by connected outputs. Skipped branches also skip their side effects and errors. Runs the full subgraph for Run to here, partial-output forwarding, or a connected Error output.',
        ),
        setting('useAsGraphPartialOutput', 'boolean', 'Forward partial outputs from the subgraph.'),
        setting('inputPortOrder', 'string-array', 'Optional input-port order.'),
        setting('outputPortOrder', 'string-array', 'Optional output-port order.'),
      ],
      applySettings: ({ node, settings }) => {
        const { inputData, ...fields } = settings;
        const data = node.data as SubGraphNode['data'];
        Object.assign(data, fields);
        if (inputData !== undefined) {
          const supplied = validateInputData(inputData);
          for (const { type, value } of Object.values(supplied)) {
            if (!isEvaluationValueCompatibleWithDataType(value as PortableJsonValue, type))
              throw new Error('Each inputData value must match its declared portable type.');
          }
          // The settings parser uses null-prototype maps. Save ordinary
          // DataValues so the typed settings compare equal after reopening.
          data.inputData = { ...data.inputData, ...structuredClone(supplied) };
        }
        return node;
      },
    });
  }

  return normalizeAdapter({
    description: getBuiltInDescription(nodeType),
    settings: ownRecordValue(STATIC_BUILT_IN_SETTINGS, nodeType) ?? [],
  });
}

// Only declared defaults contribute to the catalog fingerprint and the
// generated specification. A fresh template is checked separately in full.
function safeNodeDefaults(node: ChartNode, settings: readonly GraphBuilderSettingDescriptor[]) {
  const defaults = Object.create(null) as PortableJsonObject;
  for (const descriptor of settings) {
    const value = getPathValue(node.data, descriptor.dataPath ?? [descriptor.key]);
    if (value === undefined) continue;
    try {
      defaults[descriptor.key] = validateSettingValue(descriptor, redactSecretKeys(parsePortableJson(value)));
    } catch {
      // Omit nonportable or invalid defaults without granting extra access.
    }
  }
  return defaults;
}

function applySettings(
  node: ChartNode,
  project: GraphBuilderAuthoringProject,
  adapter: GraphBuilderNodeAuthoringAdapter,
  rawSettings: PortableJsonObject,
): ChartNode {
  const descriptors = new Map((adapter.settings ?? []).map((descriptor) => [descriptor.key, descriptor]));
  const settings = Object.create(null) as PortableJsonObject;

  for (const [index, [key, value]] of Object.entries(rawSettings).entries()) {
    const descriptor = descriptors.get(key);
    if (!descriptor) {
      throw new GraphBuilderSettingError(
        `Unsupported setting ${isGraphBuilderSecretFieldName(key) ? '(protected)' : JSON.stringify(key.slice(0, 100))} at settingIndex ${index}. Omit it or use a key from the template.`,
      );
    }
    try {
      settings[key] = validateSettingValue(descriptor, value);
    } catch (error) {
      if (error instanceof GraphBuilderSettingError)
        throw new GraphBuilderSettingError(
          `${error.message} Correct settingIndex ${index}. Other settings are retained.`,
        );
      throw error;
    }
  }

  if (adapter.applySettings) {
    const result = adapter.applySettings({
      node: cloneDeep(node),
      settings,
      project: cloneDeep(project),
    });
    assertGraphBuilderAuthoringValue(result);
    if (
      !result ||
      result.id !== node.id ||
      result.type !== node.type ||
      !deepEqual({ ...result, data: undefined }, { ...node, data: undefined }) ||
      result.data === null ||
      typeof result.data !== 'object' ||
      Array.isArray(result.data)
    ) {
      throw new Error(`Settings adapter for "${node.type}" changed fields outside node.data.`);
    }

    const beforeData = cloneDeep(node.data) as Record<string, unknown>;
    const afterData = cloneDeep(result.data) as Record<string, unknown>;
    for (const key of Object.keys(settings)) {
      const descriptor = descriptors.get(key)!;
      const path = descriptor.dataPath ?? [key];
      deletePathValue(beforeData, path);
      deletePathValue(afterData, path);
      const resultValue = getPathValue(result.data, path);
      if (resultValue === undefined) {
        throw new Error(`Settings adapter for "${node.type}" did not assign "${key}".`);
      }
      validateSettingValue(descriptor, parsePortableJson(resultValue));
    }
    if (!deepEqual(beforeData, afterData)) {
      throw new Error(`Settings adapter for "${node.type}" changed undeclared node.data fields.`);
    }
    return result;
  }

  const nextNode = cloneDeep(node);
  if (nextNode.data === null || typeof nextNode.data !== 'object' || Array.isArray(nextNode.data)) {
    throw new Error(`Node type "${node.type}" does not have an object settings payload.`);
  }
  for (const [key, value] of Object.entries(settings)) {
    const descriptor = descriptors.get(key)!;
    setPathValue(nextNode.data as Record<string, unknown>, descriptor.dataPath ?? [key], value);
  }
  return nextNode;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Validate only supplied arguments. Existing documents may carry opaque values.
function validateInputData(value: unknown, previous?: unknown) {
  if (!isRecord(value)) throw new Error('inputData requires a map of typed input values.');
  for (const [port, item] of Object.entries(value)) {
    if (isRecord(previous) && Object.hasOwn(previous, port) && deepEqual(previous[port], item)) continue;
    if (
      !port ||
      !isRecord(item) ||
      !Object.hasOwn(item, 'value') ||
      Object.keys(item).length !== 2 ||
      !dataTypes.some((type) => type === item.type)
    ) {
      throw new Error('Use an input port ID and a {type, value} pair for each inputData entry.');
    }
  }
  return value as NonNullable<SubGraphNode['data']['inputData']>;
}

function requiredSetting(type: string) {
  if (type === 'text') return 'text';
  if (type === 'loopUntil') return 'conditionType';
  if (type === 'graphInput' || type === 'graphOutput') return 'dataType';
}

// Compare serialized paths, not just the subset of keys in the settings UI.
// An unknown field may round-trip unchanged but cannot be invented or erased.
function documentSettings(
  entry: GraphBuilderAuthoringCatalogEntry,
  defaults: unknown,
  previous: unknown,
  data: unknown,
): PortableJsonObject {
  const settings = Object.create(null) as PortableJsonObject;
  const type = entry.nodeType;
  const visit = (old: unknown, next: unknown, path: string[]) => {
    if (deepEqual(old, next)) return;
    const key = path[0]!;
    if (path.length === 1) {
      if (isGraphBuilderPortMetadata(type, key)) return;
      if (key === 'inputData' && (type === 'subGraph' || type === 'loopUntil' || type === 'referencedGraphAlias')) {
        if (next !== undefined) validateInputData(next, old);
        return;
      }
      if (previous === undefined && isRecord(defaults) && deepEqual(defaults[key], next)) return;
    }
    const descriptors = entry.settings.filter((field) => {
      const segments = field.dataPath ?? [field.key];
      return path.every((name, i) => name === segments[i]);
    });
    const descriptor = descriptors.find((field) => (field.dataPath?.length ?? 1) === path.length);
    if (descriptor) {
      if (next === undefined) return;
      if (type === 'code' && descriptor.valueKind === 'string-array' && typeof next === 'string') return;
      settings[descriptor.key] = validateSettingValue(descriptor, next as PortableJsonValue);
      return;
    }
    if ((!path.length || descriptors.length) && (old === undefined || isRecord(old)) && isRecord(next)) {
      for (const child of new Set([...Object.keys(old ?? {}), ...Object.keys(next)]))
        visit(old?.[child], next[child], [...path, child]);
      return;
    }
    throw new Error('Unsupported change to ' + type + ' data.' + path.join('.') + '. Preserve undeclared settings.');
  };
  visit(previous, data, []);
  return settings;
}

function freezeCapabilities(capabilities: GraphBuilderAuthoringCapabilities): GraphBuilderAuthoringCapabilities {
  return Object.freeze({ ...capabilities });
}

function freezePortableValue<T extends PortableJsonValue>(value: T): T {
  if (Array.isArray(value)) {
    value.forEach((entry) => freezePortableValue(entry));
  } else if (value !== null && typeof value === 'object') {
    Object.values(value).forEach((entry) => freezePortableValue(entry));
  }
  return Object.freeze(value);
}

function freezeEntry(entry: GraphBuilderAuthoringCatalogEntry): GraphBuilderAuthoringCatalogEntry {
  return Object.freeze({
    ...entry,
    aliases: Object.freeze([...entry.aliases]),
    capabilities: freezeCapabilities(entry.capabilities),
    settings: Object.freeze(entry.settings.map(freezeSettingDescriptor)),
    ...(entry.safeDefaults ? { safeDefaults: freezePortableValue(cloneDeep(entry.safeDefaults)) } : {}),
  });
}

// Registry capabilities stay fixed. The choices for local graph references
// come from the same draft as the ports used for this read or validation.
function draftSettings(
  target: string | undefined,
  settings: readonly GraphBuilderSettingDescriptor[],
  project: GraphBuilderAuthoringProject,
) {
  if (!target) return settings;
  return settings.map((field) =>
    field.key === target && field.valueKind === 'string-enum'
      ? { ...field, allowedValues: Object.keys(project.graphs).sort() }
      : field,
  );
}

export class GraphBuilderAuthoringCatalogSnapshot {
  readonly #registry: NodeRegistration<any, any>;
  readonly #referencedProjects: Record<ProjectId, Project>;
  readonly #entries: readonly GraphBuilderAuthoringCatalogEntry[];
  readonly #defaults = new Map<string, Pick<ChartNode, 'title' | 'data'>>();
  readonly #localTargets = new Map<string, string>();
  readonly #entriesByChoiceId: ReadonlyMap<string, GraphBuilderAuthoringCatalogEntry>;
  readonly #adaptersByChoiceId: ReadonlyMap<string, GraphBuilderNodeAuthoringAdapter>;
  readonly #authorableNodeTypes = new Set<string>();
  readonly authoringPreferences: Readonly<{ applyDefaultNodeColors: boolean }>;
  readonly fingerprint: string;

  constructor(options: CreateGraphBuilderAuthoringCatalogOptions) {
    assertGraphBuilderAuthoringValue(options.project);
    assertGraphBuilderAuthoringValue(options.referencedProjects);
    this.#registry = options.registry;
    this.#referencedProjects = cloneDeep(options.referencedProjects);
    this.authoringPreferences = Object.freeze({
      applyDefaultNodeColors: options.authoringPreferences?.applyDefaultNodeColors ?? true,
    });
    const entries: GraphBuilderAuthoringCatalogEntry[] = [];
    const adaptersByChoiceId = new Map<string, GraphBuilderNodeAuthoringAdapter>();

    for (const nodeType of [...(options.registry.getNodeTypes() as string[])].sort()) {
      if (
        nodeType === 'referencedGraphAlias' ||
        nodeType === NODE_PREFAB_INSTANCE_TYPE ||
        nodeType === AI_ASSIST_GENERATOR_CHAT_NODE_TYPE
      ) {
        continue;
      }

      const plugin = options.registry.getPluginFor(nodeType);
      const explicitAdapter = options.safeSettingsAdapters
        ? ownRecordValue(options.safeSettingsAdapters, nodeType)
        : undefined;
      const adapter = explicitAdapter
        ? normalizeAdapter(explicitAdapter)
        : plugin
          ? normalizeAdapter(undefined)
          : createBuiltInAdapter(nodeType, options.project);
      const authoringChoiceId = `registered:${nodeType}`;
      let defaultNode: ChartNode;
      try {
        defaultNode = createAddedNode({
          nodeType,
          position: { x: 0, y: 0 },
          registry: options.registry,
          referencedProjects: this.#referencedProjects,
          project: options.project as Project,
          applyDefaultColor: this.authoringPreferences.applyDefaultNodeColors,
        });
      } catch {
        continue;
      }
      try {
        assertGraphBuilderAuthoringValue(defaultNode);
      } catch {
        continue;
      }

      this.#defaults.set(authoringChoiceId, { title: defaultNode.title, data: defaultNode.data });
      const canUseRichAdapter = !plugin || explicitAdapter !== undefined;
      const declaredSettings = adapter.settings ?? [];
      const safeDefaults = safeNodeDefaults(defaultNode, declaredSettings);
      const template =
        !plugin && !explicitAdapter
          ? builtInTemplateHelp(nodeType, declaredSettings, options.project)
          : { settings: declaredSettings };

      entries.push(
        freezeEntry({
          authoringChoiceId,
          family: 'registered',
          nodeType,
          displayName: options.registry.getDynamicDisplayName(nodeType),
          description: adapter.description ?? '',
          aliases: adapter.aliases ?? [],
          capabilities: {
            createWithDefaults: true,
            resolvePorts: canUseRichAdapter,
            configureSettings: template.settings.length > 0,
          },
          ...template,
          ...(Object.keys(safeDefaults).length > 0 ? { safeDefaults } : {}),
        }),
      );
      // Explicit adapters and plugins own their own allowed values.
      if (!plugin && !explicitAdapter) {
        if (nodeType === 'subGraph' || nodeType === 'graphReference') this.#localTargets.set(nodeType, 'graphId');
        if (nodeType === 'loopUntil' || nodeType === 'cron') this.#localTargets.set(nodeType, 'targetGraph');
      }
      adaptersByChoiceId.set(authoringChoiceId, adapter);
      if (canUseRichAdapter) {
        this.#authorableNodeTypes.add(nodeType);
      }
    }

    for (const [projectId, referencedProject] of Object.entries(this.#referencedProjects).sort(([a], [b]) =>
      compareGraphBuilderStrings(a, b),
    )) {
      for (const [graphId, graph] of Object.entries(referencedProject.graphs).sort(([a], [b]) =>
        compareGraphBuilderStrings(a, b),
      )) {
        const authoringChoiceId = `referenced-graph-alias:${encodeURIComponent(projectId)}:${encodeURIComponent(graphId)}`;
        const adapter = normalizeAdapter({
          description: 'Runs a graph from a referenced Rivet project.',
          settings: [
            setting('useErrorOutput', 'boolean', 'Expose an error output.'),
            setting('outputCostDuration', 'boolean', 'Expose cost and duration outputs.'),
          ],
        });
        entries.push(
          freezeEntry({
            authoringChoiceId,
            family: 'referenced-graph-alias',
            nodeType: 'referencedGraphAlias',
            displayName: graph.metadata?.name ?? 'Unknown Graph',
            description: adapter.description ?? '',
            aliases: ['referenced graph', referencedProject.metadata.title],
            capabilities: {
              createWithDefaults: true,
              resolvePorts: true,
              configureSettings: true,
            },
            settings: adapter.settings ?? [],
            referencedProjectId: projectId,
            referencedGraphId: graphId,
          }),
        );
        adaptersByChoiceId.set(authoringChoiceId, adapter);
        this.#authorableNodeTypes.add('referencedGraphAlias');
      }
    }

    for (const [prefabId, prefab] of Object.entries(options.project.nodePrefabs ?? {}).sort(([a], [b]) =>
      compareGraphBuilderStrings(a, b),
    )) {
      // Validation checks the effective source type for a new linked node too.
      if (!this.hasAuthoringAdapter(prefab.sourceNode.type)) continue;
      const authoringChoiceId = `node-prefab:${encodeURIComponent(prefabId)}`;
      entries.push(
        freezeEntry({
          authoringChoiceId,
          family: 'node-prefab',
          nodeType: NODE_PREFAB_INSTANCE_TYPE,
          displayName: prefab.sourceNode.title || 'Untitled library node',
          description: 'Creates a linked, read-only instance of a project library node.',
          aliases: ['linked node', 'library node', prefab.sourceNode.type],
          capabilities: {
            createWithDefaults: true,
            resolvePorts: true,
            configureSettings: false,
          },
          settings: [],
          nodePrefabId: prefabId,
        }),
      );
    }

    entries.sort((left, right) => compareGraphBuilderStrings(left.authoringChoiceId, right.authoringChoiceId));
    this.#entries = Object.freeze(entries);
    this.#entriesByChoiceId = new Map(entries.map((entry) => [entry.authoringChoiceId, entry]));
    this.#adaptersByChoiceId = adaptersByChoiceId;
    this.fingerprint = hashCanonicalGraphBuilderAuthoringValue({
      authoringPreferences: this.authoringPreferences,
      entries: entries.map(({ safeDefaults, ...entry }) => ({ ...entry, safeDefaults: safeDefaults ?? null })),
    });
  }

  listEntries(): readonly GraphBuilderAuthoringCatalogEntry[] {
    return this.#entries;
  }

  getEntry(
    authoringChoiceId: string,
    project?: GraphBuilderAuthoringProject,
  ): GraphBuilderAuthoringCatalogEntry | undefined {
    const entry = this.#entriesByChoiceId.get(authoringChoiceId);
    if (!entry || !project || entry.family !== 'registered') return entry;
    const target = this.#localTargets.get(entry.nodeType);
    if (!target) return entry;
    return {
      ...entry,
      settings: draftSettings(target, entry.settings, project),
    };
  }

  getTitleDefaults(nodeType: string) {
    return {
      displayType: this.#registry.getDynamicDisplayName(nodeType),
      defaultTitle: this.#defaults.get(`registered:${nodeType}`)?.title,
    };
  }

  resolveAuthoringChoiceId(value: string): string | undefined {
    if (this.#entriesByChoiceId.has(value)) {
      return value;
    }

    const registeredChoiceId = `registered:${value}`;
    const registeredEntry = this.#entriesByChoiceId.get(registeredChoiceId);
    return registeredEntry?.family === 'registered' ? registeredChoiceId : undefined;
  }

  getNodeAuthoringChoiceId(node: ChartNode): string | undefined {
    let authoringChoiceId: string;
    try {
      if (node.type === NODE_PREFAB_INSTANCE_TYPE) {
        const prefabId = (node.data as { prefabId?: unknown } | undefined)?.prefabId;
        if (typeof prefabId !== 'string' || prefabId.length === 0) {
          return undefined;
        }
        authoringChoiceId = `node-prefab:${encodeURIComponent(prefabId)}`;
      } else if (node.type === 'referencedGraphAlias') {
        const data = node.data as { projectId?: unknown; graphId?: unknown } | undefined;
        if (
          typeof data?.projectId !== 'string' ||
          data.projectId.length === 0 ||
          typeof data.graphId !== 'string' ||
          data.graphId.length === 0
        ) {
          return undefined;
        }
        authoringChoiceId = `referenced-graph-alias:${encodeURIComponent(data.projectId)}:${encodeURIComponent(data.graphId)}`;
      } else {
        authoringChoiceId = `registered:${node.type}`;
      }
    } catch {
      return undefined;
    }

    return authoringChoiceId.length <= GRAPH_BUILDER_LIMITS.maxIdentifierLength &&
      this.#entriesByChoiceId.has(authoringChoiceId)
      ? authoringChoiceId
      : undefined;
  }

  hasAuthoringAdapter(nodeType: string): boolean {
    return this.#authorableNodeTypes.has(nodeType);
  }

  /** Values stay inside the verifier for comparison with the captured setting. */
  invalidSettings(node: ChartNode, project?: GraphBuilderAuthoringProject): { key: string; value: unknown }[] {
    const choice = this.getNodeAuthoringChoiceId(node);
    const entry = choice && this.getEntry(choice, project);
    if (!entry || entry.family !== 'registered' || this.#registry.getPluginFor(node.type)) return [];
    if (!node.data || typeof node.data !== 'object' || Array.isArray(node.data))
      return [{ key: 'data', value: node.data }];
    const invalid: { key: string; value: unknown }[] = [];
    const required = requiredSetting(node.type);
    if (required && !Object.hasOwn(node.data, required)) invalid.push({ key: required, value: undefined });
    for (const descriptor of entry.settings) {
      const value = getPathValue(node.data, descriptor.dataPath ?? [descriptor.key]);
      if (value === undefined || descriptor.valueKind === 'portable-json') continue;
      if (node.type === 'code' && descriptor.valueKind === 'string-array' && typeof value === 'string') continue;
      try {
        validateSettingValue(descriptor, value as PortableJsonValue);
      } catch {
        invalid.push({ key: descriptor.key, value });
      }
    }
    return invalid;
  }

  getDirectNodeMutationRejectionReason(baseNode: ChartNode | undefined, candidateNode: ChartNode): string | undefined {
    if (baseNode?.type === AI_ASSIST_GENERATOR_CHAT_NODE_TYPE) {
      // Only presentation may change. In particular, port metadata grants no
      // permission to turn a dormant model call back on or change variants.
      const configuration = (node: ChartNode) =>
        canonicalGraphBuilderAuthoringStringify({ ...node, title: undefined, visualData: undefined });
      if (configuration(baseNode) !== configuration(candidateNode))
        return 'The private Code generator Chat node only supports presentation edits.';
    }
    if (candidateNode.type === 'graphInput' && isRecord(candidateNode.data)) {
      const { dataType, defaultValue } = candidateNode.data;
      const prior = baseNode?.type === 'graphInput' && isRecord(baseNode.data) ? baseNode.data : undefined;
      if (
        isRecord(defaultValue) &&
        'type' in defaultValue &&
        'value' in defaultValue &&
        typeof dataType === 'string' &&
        isPortableEvaluationDataType(dataType) &&
        dataType !== 'object' &&
        dataType !== 'any' &&
        (prior?.dataType !== dataType || !deepEqual(prior.defaultValue, defaultValue))
      ) {
        return 'Graph Input defaultValue takes the raw JSON value. Use {type, value} only for a Subgraph call argument.';
      }
    }
    if (candidateNode.type === 'delegateFunctionCall') {
      const configurationChanged =
        !baseNode ||
        baseNode.type !== candidateNode.type ||
        !deepEqual(delegateConfigurationState(baseNode), delegateConfigurationState(candidateNode));
      return configurationChanged ? getDelegateFunctionCallConfigurationError(candidateNode) : undefined;
    }

    return undefined;
  }

  validateDocumentEdits(before: NodeGraph, after: NodeGraph, project: GraphBuilderAuthoringProject) {
    const prior = new Map(before.nodes.map((node) => [node.id, node]));
    for (const node of after.nodes) {
      const previous = prior.get(node.id);
      if (previous && previous.type !== node.type) throw new Error('Use a fresh node ID for a type replacement.');
      if (previous && deepEqual(previous.data, node.data) && deepEqual(previous.variants, node.variants)) continue;
      const choice = this.getNodeAuthoringChoiceId(node);
      const entry = choice && this.getEntry(choice, project);
      if (!choice || !entry) throw new Error('No supported settings for this node type.');
      if (entry.family !== 'registered' && previous && this.getNodeAuthoringChoiceId(previous) !== choice)
        throw new Error('Linked identities cannot be replaced in place.');
      const defaults =
        entry.family === 'node-prefab'
          ? { prefabId: entry.nodePrefabId }
          : entry.family === 'referenced-graph-alias'
            ? { projectId: entry.referencedProjectId, graphId: entry.referencedGraphId }
            : this.#defaults.get(choice)?.data;
      const validate = (old: unknown, data: unknown) => {
        if (deepEqual(old, data)) return;
        const settings = documentSettings(entry, defaults, old, data);
        const issue = nodeSettingIssues({ type: node.type, data }, project, old, after.metadata?.id).find(
          (issue) => !issue.existing,
        );
        if (issue) throw new GraphBuilderSettingError(issue.message);
        const required = requiredSetting(node.type);
        if (
          required &&
          (!isRecord(data) || !Object.hasOwn(data, required)) &&
          (!isRecord(old) || Object.hasOwn(old, required))
        )
          throw new Error(node.type + ' requires data.' + required + '.');
        if (this.#adaptersByChoiceId.get(choice)?.applySettings && Object.keys(settings).length) {
          try {
            const configured = this.configureNode({ ...node, data }, project, settings);
            if (!deepEqual(configured.data, data)) throw new Error();
          } catch {
            throw new Error('Invalid settings for ' + node.type + '. Check the configured template.');
          }
        }
      };
      validate(previous?.data, node.data);
      const variants = new Map(previous?.variants?.map((variant) => [variant.id, variant.data]));
      for (const variant of node.variants ?? []) validate(variants.get(variant.id), variant.data);
    }
  }

  configureNode(
    node: ChartNode,
    project: GraphBuilderAuthoringProject,
    settings: PortableJsonObject,
    mode: 'create' | 'update' = 'update',
  ): ChartNode {
    if (!Object.keys(settings).length) return node;
    const choice = this.getNodeAuthoringChoiceId(node);
    const entry = choice && this.getEntry(choice, project);
    if (!choice || !entry) throw new Error('No writable settings for this node.');
    if (entry.family === 'node-prefab') throw new Error('Linked library nodes are read-only in Graph Builder.');
    const configured = applySettings(
      node,
      project,
      { ...this.#adaptersByChoiceId.get(choice), settings: entry.settings },
      settings,
    );
    const issue = nodeSettingIssues(configured, project, mode === 'update' ? node.data : undefined).find(
      (issue) => !issue.existing,
    );
    if (issue) throw new GraphBuilderSettingError(issue.message);
    return configured;
  }

  createNode(input: {
    authoringChoiceId: string;
    allocatedNodeId: NodeId;
    project: GraphBuilderAuthoringProject;
    settings?: PortableJsonObject;
  }): ChartNode {
    const entry = this.getEntry(input.authoringChoiceId, input.project);
    if (!entry || !entry.capabilities.createWithDefaults) {
      throw new Error(`Unknown or unsupported authoring choice "${input.authoringChoiceId}".`);
    }

    const nodeType =
      entry.family === 'referenced-graph-alias'
        ? `referencedGraphAlias:${entry.referencedProjectId}:${entry.referencedGraphId}`
        : entry.family === 'node-prefab'
          ? `${NODE_PREFAB_INSTANCE_TYPE}:${entry.nodePrefabId}`
          : entry.nodeType;
    const node = createAddedNode({
      nodeType,
      position: { x: 0, y: 0 },
      registry: this.#registry,
      referencedProjects: this.#referencedProjects,
      project: input.project as Project,
      appliedId: input.allocatedNodeId,
      applyDefaultColor: this.authoringPreferences.applyDefaultNodeColors,
    });
    // Formatting a receipt or ID must preserve interpolated text verbatim.
    // Explicit template settings below still take precedence.
    if (nodeType === 'text' && !this.#registry.getPluginFor(nodeType)) {
      node.data = { ...(node.data as object), normalizeLineEndings: false };
    }
    assertGraphBuilderAuthoringValue(node);

    if (!input.settings || !Object.keys(input.settings).length) return node;
    const configured = this.configureNode(node, input.project, input.settings, 'create');
    prepareGraphBuilderListEdits(node, configured, []);
    return configured;
  }
}

export function createGraphBuilderAuthoringCatalog(
  options: CreateGraphBuilderAuthoringCatalogOptions,
): GraphBuilderAuthoringCatalogSnapshot {
  return new GraphBuilderAuthoringCatalogSnapshot(options);
}
