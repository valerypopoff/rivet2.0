import { z } from 'zod';
import { parsePortableJson } from '../../domain/graphBuilder/portableJson.js';

export function safeExampleId(id: string) {
  return typeof id === 'string' && id.length > 0 && !Object.hasOwn(Object.prototype, id) && id !== 'prototype';
}

export function supportsExamplePort(data: { id: string; dataType: string }) {
  return safeExampleId(data?.id) && ['string', 'number', 'boolean', 'object'].includes(data.dataType);
}

const exampleValuesSchema = z.record(
  z
    .string()
    .min(1)
    .max(500)
    .refine((key) => key.trim() === key),
  z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('string'), value: z.string() }),
    z.strictObject({ type: z.literal('number'), value: z.number() }),
    z.strictObject({ type: z.literal('boolean'), value: z.boolean() }),
    z.strictObject({ type: z.literal('object'), value: z.record(z.string(), z.json()) }),
  ]),
);
export const exampleSchema = z.strictObject({
  inputs: exampleValuesSchema,
  outputs: exampleValuesSchema.refine((outputs) => Object.keys(outputs).length > 0, 'Expected outputs are required'),
});

export type GraphBuilderExample = z.infer<typeof exampleSchema>;
export const exampleResultSchema = z.enum([
  'passed',
  'not-run',
  'unsupported-graph',
  'invalid-graph',
  'boundary-mismatch',
  'execution-error',
  'output-mismatch',
]);
export type GraphBuilderExampleResult = z.infer<typeof exampleResultSchema>;

export const MAX_FIXTURE_GRAPH_VISITS = 16;
export const MAX_EXAMPLES = 8;
export const MAX_EXAMPLE_BYTES = 16_384;
const plainValues = z
  .record(z.string(), z.json())
  .transform((values) =>
    Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { type: typeof value, value }])),
  );
const userExamples = z
  .array(z.strictObject({ inputs: plainValues, outputs: plainValues }).pipe(exampleSchema))
  .min(1)
  .max(MAX_EXAMPLES);

/** Parse the evaluation harness's plain JSON fixture into typed Core inputs and expectations. */
export function parseGraphBuilderExamples(text: string): GraphBuilderExample[] | undefined {
  if (!text.trim()) return [];
  if (text.length > MAX_EXAMPLE_BYTES) return undefined;
  try {
    const input = parsePortableJson(JSON.parse(text), { maxBytes: MAX_EXAMPLE_BYTES });
    return userExamples.safeParse(input).data;
  } catch {
    return undefined;
  }
}
