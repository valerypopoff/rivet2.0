import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeRegistration, dataTypes, registerBuiltInNodes } from '@valerypopoff/rivet2-core';
import { isGraphBuilderSecretFieldName } from '../../packages/app/src/features/graphBuilder/secretFields.ts';
import {
  BUILT_IN_NODE_DOCUMENTATION_SLUGS,
  getNodeReferenceFileName,
  INTERNAL_BUILT_IN_NODE_TYPES_WITHOUT_NODE_REFERENCE,
} from '../../packages/app/src/utils/nodeDocumentation.ts';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const assetRelativePath = 'packages/app/graphs/graph-builder-node-specs.generated.json';
const assetPath = join(repoRoot, assetRelativePath);
const helpRelativePath = 'packages/app/graphs/graph-builder-node-help.generated.json';
const helpPath = join(repoRoot, helpRelativePath);
const nodeDocsPath = join(repoRoot, 'packages/docs/docs/node-reference');
const shouldWrite = process.argv.includes('--write');

function compactMarkdown(content) {
  return content
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
    .replace(/import .*?;\r?\n/g, '')
    .replace(/<\/?[A-Za-z][^>\n]*>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[[^\]]+\]\([^)]*\)/g, (match) => match.match(/^\[([^\]]+)\]/)?.[1] ?? match)
    .replace(/:::([a-z]+)?/g, ' ')
    .replace(/[`*#]/g, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractHelpDescription(content) {
  const withoutFrontmatter = content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  const overview = withoutFrontmatter.match(/## Overview\s+([\s\S]*?)(?:\r?\n## |\r?\n<Tabs|\r?\n### |$)/)?.[1];
  const text = compactMarkdown(overview ?? withoutFrontmatter);
  if (text.length <= 900) return text;
  const end = text.lastIndexOf('. ', 900);
  return end > 0 ? text.slice(0, end + 1) : text.slice(0, 899) + '…';
}

// These are snapshots of built-in controls on a fresh node. No session settings,
// plugins, provider lookups or user projects participate in generation.
function editorSettings(node, editors) {
  const settings = new Map();
  const bindings = [];
  function add(key, valueKind, description, extra = {}) {
    if (!key || isGraphBuilderSecretFieldName(key)) return;
    if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key)) throw new Error(`Unsupported editor key: ${key}`);
    settings.set(key, { key, valueKind, description: description || key, ...extra });
  }
  function visit(editor) {
    if (editor.type === 'group') {
      editor.editors.forEach(visit);
      return;
    }
    const { dataKey, label, useInputToggleDataKey } = editor;
    if (useInputToggleDataKey) add(useInputToggleDataKey, 'boolean', `Read ${label || dataKey} from an input.`);
    switch (editor.type) {
      case 'string':
      case 'code':
      case 'datasetSelector':
      case 'directoryBrowser':
      case 'filePathBrowser':
        add(dataKey, 'string', label);
        break;
      case 'toggle':
        add(dataKey, 'boolean', label);
        break;
      case 'number': {
        add(dataKey, 'number', label, {
          ...(Number.isFinite(editor.min) ? { min: editor.min } : {}),
          ...(Number.isFinite(editor.max) ? { max: editor.max } : {}),
        });
        break;
      }
      case 'stringList':
        add(dataKey, 'string-array', label);
        if (editor.portBinding) bindings.push({ dataKey, portBinding: editor.portBinding });
        break;
      case 'custom':
        if (
          ['GetGlobalVariableSelector', 'GetStoredValueSelector', 'KnowledgeStoreSelector'].includes(
            editor.customEditorId,
          )
        ) {
          add(dataKey, 'string', label);
        }
        // Custom model pickers have no dataKey. Do not snapshot live model lists.
        if (editor.customEditorId === 'LLMChatV2ModelCatalog' || editor.customEditorId === 'ClassifierModel') {
          add('model', 'string', 'Model ID for the selected provider.');
          add('useModelInput', 'boolean', 'Read the model from an input.');
        }
        if (editor.customEditorId === 'LLMChatV2Configuration' || editor.customEditorId === 'ClassifierConfiguration') {
          add('configurationMode', 'string-enum', 'Configuration source', { allowedValues: ['inline', 'profile'] });
        }
        break;
      case 'dataTypeSelector':
        add(dataKey, 'string-enum', label, { allowedValues: editor.allowedDataTypes ?? dataTypes });
        break;
      case 'dropdown':
      case 'segmented': {
        const values = editor.options.map((option) => option.value);
        if (!values.length) {
          if (dataKey === 'serverId') add(dataKey, 'string', 'Existing MCP server ID.');
          break;
        }
        if (values.every((value) => typeof value === 'boolean')) add(dataKey, 'boolean', label);
        else if (values.every((value) => typeof value === 'string')) {
          add(dataKey, 'string-enum', label, { allowedValues: values });
        }
        break;
      }
    }
  }
  editors.forEach(visit);
  // These two built-ins have configurable data without editor definitions.
  if (node.type === 'callGraph') add('useErrorOutput', 'boolean', 'Expose an error output.');
  if (node.type === 'readDirectory') {
    for (const key of ['path', 'recursive', 'includeDirectories', 'filterGlobs', 'relative', 'ignores']) {
      const value = node.data[key];
      add(key, Array.isArray(value) ? 'string-array' : typeof value, key);
      if (key !== 'ignores')
        add(`use${key[0].toUpperCase()}${key.slice(1)}Input`, 'boolean', `Read ${key} from an input.`);
    }
  }
  return { descriptors: [...settings.values()], bindings };
}

async function buildHelpAsset(registry) {
  const descriptions = {};
  const settings = {};
  const portBindings = {};
  const project = { metadata: { id: 'node-help', title: 'Node help' }, graphs: {} };
  for (const type of [...registry.getNodeTypes()].sort()) {
    if (INTERNAL_BUILT_IN_NODE_TYPES_WITHOUT_NODE_REFERENCE.has(type)) continue;
    const slug = BUILT_IN_NODE_DOCUMENTATION_SLUGS[type];
    if (!slug) throw new Error(`Missing node-reference mapping for "${type}".`);
    const content = readFileSync(join(nodeDocsPath, getNodeReferenceFileName(slug)), 'utf8');
    descriptions[type] = extractHelpDescription(content);
    const node = registry.createDynamic(type);
    const editors = await registry.createDynamicImpl(node).getEditors({
      node,
      project,
      referencedProjects: {},
      settings: {},
      executor: 'nodejs',
      getChatModelOptions: async () => [],
      getPluginConfig: () => undefined,
    });
    const { descriptors, bindings } = editorSettings(node, editors);
    if (descriptors.length) settings[type] = descriptors;
    if (bindings.length) portBindings[type] = bindings;
  }
  return { formatVersion: 2, descriptions, settings, portBindings };
}

function buildAsset(createGraphBuilderAuthoringCatalog, registry) {
  const graphId = 'graph-builder-node-spec-generation';
  const project = {
    metadata: {
      id: 'graph-builder-node-spec-project',
      title: 'Graph Builder node specification generation',
      description: '',
      mainGraphId: graphId,
    },
    graphs: {
      [graphId]: {
        metadata: {
          id: graphId,
          name: 'Generation graph',
          description: '',
        },
        nodes: [],
        connections: [],
      },
    },
  };
  const catalog = createGraphBuilderAuthoringCatalog({
    registry,
    project,
    referencedProjects: {},
  });
  const entries = catalog
    .listEntries()
    .filter((entry) => entry.family === 'registered')
    .map((entry) => ({
      authoringChoiceId: entry.authoringChoiceId,
      nodeType: entry.nodeType,
      displayName: entry.displayName,
      description: entry.description,
      aliases: [...entry.aliases],
      capabilities: entry.capabilities,
      settings: entry.settings.map((setting) => ({
        key: setting.key,
        valueKind: setting.valueKind,
        description: setting.description,
        ...(setting.min !== undefined ? { min: setting.min } : {}),
        ...(setting.max !== undefined ? { max: setting.max } : {}),
        ...(setting.allowedValues ? { allowedValues: [...setting.allowedValues] } : {}),
      })),
      ...(entry.safeDefaults ? { safeDefaults: entry.safeDefaults } : {}),
    }));

  return {
    formatVersion: 2,
    catalogFingerprint: catalog.fingerprint,
    entries,
  };
}

const registry = registerBuiltInNodes(new NodeRegistration());
const expectedHelp = `${JSON.stringify(await buildHelpAsset(registry), null, 2)}\n`;

if (
  !shouldWrite &&
  (!existsSync(helpPath) || readFileSync(helpPath, 'utf8').replace(/\r\n?/g, '\n') !== expectedHelp)
) {
  console.error(`Missing or stale generated Graph Builder node help: ${helpRelativePath}`);
  console.error('Run: yarn check:graph-builder-node-specs --write');
  process.exit(1);
}

if (shouldWrite) {
  writeFileSync(helpPath, expectedHelp);
}

const { createGraphBuilderAuthoringCatalog } = await import(
  '../../packages/app/src/features/graphBuilder/authoringCatalog.ts'
);
const expected = `${JSON.stringify(buildAsset(createGraphBuilderAuthoringCatalog, registry), null, 2)}\n`;

if (shouldWrite) {
  writeFileSync(assetPath, expected);
  console.log(`Updated ${helpRelativePath}.`);
  console.log(`Updated ${assetRelativePath}.`);
  process.exit(0);
}

if (!existsSync(assetPath)) {
  console.error(`Missing generated Graph Builder node specifications: ${assetRelativePath}`);
  console.error('Run: yarn check:graph-builder-node-specs --write');
  process.exit(1);
}

const current = readFileSync(assetPath, 'utf8').replace(/\r\n?/g, '\n');
if (current !== expected) {
  console.error(`Stale generated Graph Builder node specifications: ${assetRelativePath}`);
  console.error('Run: yarn check:graph-builder-node-specs --write');
  process.exit(1);
}

console.log(
  `Graph Builder node help and specifications are fresh (${buildAsset(createGraphBuilderAuthoringCatalog, registry).entries.length} built-in choices).`,
);
