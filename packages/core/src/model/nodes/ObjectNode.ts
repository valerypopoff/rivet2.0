import type { ChartNode, NodeId, NodeInputDefinition, NodeOutputDefinition, PortId } from '../NodeBase.js';
import { nanoid } from 'nanoid/non-secure';
import { NodeImpl, type NodeUIData } from '../NodeImpl.js';
import { nodeDefinition } from '../NodeDefinition.js';
import type { DataValue } from '../DataValue.js';
import { dedent } from 'ts-dedent';
import type { EditorDefinition } from '../EditorDefinition.js';
import type { InternalProcessContext } from '../ProcessContext.js';
import {
  extractInterpolationVariables,
  getInterpolationGlobalValues,
  parseInterpolationTemplate,
  protectEscapedInterpolationTokens,
  resolveInterpolationExpressionRawValue,
  restoreEscapedInterpolationTokens,
  unwrapPotentialDataValue,
  type InterpolationGuard,
} from '../../utils/interpolation.js';
import { createInterpolationInputDefinition } from '../interpolationInputDefinition.js';

export type ObjectNode = ChartNode<'object', ObjectNodeData>;

export type ObjectNodeData = {
  jsonTemplate: string;
};

/** Bound canvas rendering without parsing or rewriting interpolation tokens. */
export function jsonTemplatePreview(template: string): string {
  return template
    .split('\n', 15)
    .map((line) => (line.length > 1000 ? line.slice(0, 1000) + '...' : line))
    .join('\n')
    .trim();
}

const DEFAULT_JSON_TEMPLATE = `{
  "key": "{{input}}"
}`;

function isEscapedCharacter(value: string, index: number): boolean {
  let backslashCount = 0;

  for (let i = index - 1; i >= 0 && value[i] === '\\'; i--) {
    backslashCount++;
  }

  return backslashCount % 2 === 1;
}

function isUnescapedQuoteAt(value: string, index: number): boolean {
  return index >= 0 && index < value.length && value[index] === '"' && !isEscapedCharacter(value, index);
}

function stringifyJsonValue(value: any): string {
  if (value == null) {
    return 'null';
  }

  return JSON.stringify(value) as string;
}

function stringifyWholeQuotedJsonValue(value: any): string {
  if (value == null) {
    return 'null';
  }

  if (typeof value === 'string') {
    return JSON.stringify(value);
  }

  return JSON.stringify(JSON.stringify(value)) as string;
}

function stringifyEmbeddedJsonStringFragment(value: any): string {
  const fragment = value == null ? 'null' : typeof value === 'string' ? value : JSON.stringify(value) ?? 'null';

  return JSON.stringify(fragment).slice(1, -1);
}

/**
 * Interpolates a JSON template without parsing it. Shared by Object and other
 * first-party nodes which author structured EntryType values.
 */
export function interpolateJsonTemplate(
  baseString: string,
  values: Record<string, unknown>,
  graphInputNodeValues?: Record<string, DataValue>,
  contextValues?: Record<string, DataValue>,
  globalValues?: Record<string, unknown>,
  guard?: InterpolationGuard,
  unwrapVariableDataValues = false,
): string {
  guard?.check();
  const protectedBaseString = protectEscapedInterpolationTokens(baseString);
  const parsedTemplate = parseInterpolationTemplate(protectedBaseString, guard?.check, guard?.tokenLimit);

  if (parsedTemplate.tokens.length === 0) {
    return restoreEscapedInterpolationTokens(protectedBaseString);
  }

  let result = '';
  let cursor = 0;
  let quoteCursor = 0;
  let insideString = false;
  let escaped = false;
  const append = (fragment: string) => {
    guard?.output(fragment, result.length);
    result += fragment;
  };

  for (const token of parsedTemplate.tokens) {
    const tokenSpan = token.span;
    guard?.check();
    // Scan authored quotes once, including token contents, matching the old
    // per-token scan without repeatedly walking the entire template prefix.
    for (; quoteCursor < tokenSpan.start; quoteCursor++) {
      if ((quoteCursor & 4095) === 0) guard?.check();
      const character = protectedBaseString[quoteCursor];
      if (character === '"' && !escaped) insideString = !insideString;
      escaped = character === '\\' && !escaped;
    }
    const isInsideString = insideString;
    const isWholeQuotedToken =
      isInsideString &&
      isUnescapedQuoteAt(protectedBaseString, tokenSpan.start - 1) &&
      isUnescapedQuoteAt(protectedBaseString, tokenSpan.end);
    const replacementStart = isWholeQuotedToken ? tokenSpan.start - 1 : tokenSpan.start;
    const replacementEnd = isWholeQuotedToken ? tokenSpan.end + 1 : tokenSpan.end;
    const value = token.reference
      ? resolveInterpolationExpressionRawValue(token.reference, {
          variables: values,
          graphInputValues: graphInputNodeValues,
          contextValues,
          globalValues,
          unwrapVariableDataValues,
          guard,
        })
      : undefined;

    // Restore escaped delimiters only from the authored JSON template. An
    // interpolated string may itself contain literal interpolation syntax and
    // must not be processed again while the final JSON is assembled.
    append(restoreEscapedInterpolationTokens(protectedBaseString.slice(cursor, replacementStart)));

    if (isInsideString && !isWholeQuotedToken) {
      append(stringifyEmbeddedJsonStringFragment(value));
    } else if (isWholeQuotedToken) {
      append(stringifyWholeQuotedJsonValue(value));
    } else {
      append(stringifyJsonValue(value));
    }

    cursor = replacementEnd;
  }

  append(restoreEscapedInterpolationTokens(protectedBaseString.slice(cursor)));
  return result;
}

export class ObjectNodeImpl extends NodeImpl<ObjectNode> {
  static create(): ObjectNode {
    const chartNode: ObjectNode = {
      type: 'object',
      title: 'Object',
      id: nanoid() as NodeId,
      visualData: {
        x: 0,
        y: 0,
        width: 200,
      },
      data: {
        jsonTemplate: DEFAULT_JSON_TEMPLATE,
      },
    };

    return chartNode;
  }

  getInputDefinitions(): NodeInputDefinition[] {
    const inputTokens = extractInterpolationVariables(this.chartNode.data.jsonTemplate ?? '');

    return inputTokens.map((inputName) => {
      return createInterpolationInputDefinition({
        interpolationName: inputName,
        dataType: 'any',
        required: false,
      });
    });
  }

  getOutputDefinitions(): NodeOutputDefinition[] {
    return [
      {
        dataType: ['object', 'object[]'],
        id: 'output' as PortId,
        title: 'Output',
      },
    ];
  }

  getEditors(): EditorDefinition<ObjectNode>[] {
    return [
      {
        type: 'custom',
        customEditorId: 'ObjectNodeAiAssist',
        label: 'AI Assist',
      },
      {
        type: 'code',
        label: 'JSON Template',
        dataKey: 'jsonTemplate',
        language: 'json',
        interpolationSyntax: 'json-template',
        theme: 'prompt-interpolation',
        enableFolding: true,
      },
    ];
  }

  static getUIData(): NodeUIData {
    return {
      infoBoxBody: dedent`
        Creates an object from input values and a JSON template, escaping the input values and inserting them into the template.

        Use double-quotes around the input values to escape them. String values are automatically escaped.

        Useful for creating objects from multiple inputs.
      `,
      infoBoxTitle: 'Object Node',
      contextMenuTitle: 'Object',
      group: ['Objects'],
    };
  }

  interpolate(
    baseString: string,
    values: Record<string, unknown>,
    graphInputNodeValues?: Record<string, DataValue>,
    contextValues?: Record<string, DataValue>,
    globalValues?: Record<string, unknown>,
  ): string {
    return interpolateJsonTemplate(baseString, values, graphInputNodeValues, contextValues, globalValues);
  }

  async process(
    inputs: Record<string, DataValue>,
    context: InternalProcessContext,
  ): Promise<Record<string, DataValue>> {
    const inputMap = Object.keys(inputs).reduce(
      (acc, key) => {
        acc[key] = unwrapPotentialDataValue(inputs[key]);
        return acc;
      },
      {} as Record<string, unknown>,
    );

    const interpolatedString = this.interpolate(
      this.chartNode.data.jsonTemplate,
      inputMap,
      context.graphInputNodeValues, // Pass graph inputs
      context.contextValues, // Pass context values
      getInterpolationGlobalValues(this.chartNode.data.jsonTemplate, context.getGlobal),
    );

    let outputValue: Record<string, unknown> | unknown[];

    try {
      outputValue = JSON.parse(interpolatedString) as Record<string, unknown> | unknown[];
    } catch (err) {
      throw new Error(`Failed to parse JSON template: ${(err as Error).message}`);
    }

    const outputType = Array.isArray(outputValue) ? 'object[]' : 'object';

    return {
      output: {
        type: outputType,
        value: outputValue,
      } as DataValue,
    };
  }
}

export const objectNode = nodeDefinition(ObjectNodeImpl, 'Object');
