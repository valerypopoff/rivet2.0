import { randomUUID } from 'node:crypto';

import { badRequest } from '../../utils/httpError.js';

export const PROJECT_EXTENSION = '.rivet-project';

export function sanitizeWorkflowName(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw badRequest(`Missing ${label}`);
  }

  const trimmed = value.trim();
  if (!trimmed) {
    throw badRequest(`Missing ${label}`);
  }

  if (trimmed === '.' || trimmed === '..') {
    throw badRequest(`Invalid ${label}`);
  }

  if (trimmed.startsWith('.')) {
    throw badRequest(`${label} must not start with a dot`);
  }

  if (/[\\/]/.test(trimmed)) {
    throw badRequest(`${label} must not contain path separators`);
  }

  if (/[<>:"|?*]/.test(trimmed)) {
    throw badRequest(`${label} contains invalid filesystem characters`);
  }

  return trimmed;
}

function quoteForYaml(value: string): string {
  return JSON.stringify(value);
}

export function createBlankProjectFile(projectName: string): string {
  const projectId = randomUUID();
  const graphId = randomUUID();

  return [
    'version: 4',
    'data:',
    '  metadata:',
    `    id: ${quoteForYaml(projectId)}`,
    `    title: ${quoteForYaml(projectName)}`,
    '    description: ""',
    `    mainGraphId: ${quoteForYaml(graphId)}`,
    '  graphs:',
    `    ${quoteForYaml(graphId)}:`,
    '      metadata:',
    `        id: ${quoteForYaml(graphId)}`,
    '        name: "Main Graph"',
    '        description: ""',
    '      nodes: {}',
    '  plugins: []',
    '  references: []',
    '',
  ].join('\n');
}
