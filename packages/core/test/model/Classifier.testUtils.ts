import {
  ClassifierProfileNodeImpl,
  type ClassifierProfileConfiguration,
  type Inputs,
  type InternalProcessContext,
} from '../../src/index.js';

export async function buildClassifierProfile(
  context: InternalProcessContext,
  configuration: ClassifierProfileConfiguration,
  inputs: Inputs = {},
) {
  const node = ClassifierProfileNodeImpl.create();
  node.data = { ...node.data, apiKeySource: 'classifier-settings', ...configuration };
  const { profile } = await new ClassifierProfileNodeImpl(node).process(inputs, { ...context, node });
  return profile!;
}

/** TypeSafe answers alias requests with a versioned model ID. */
export function jevResponseModel(model: string): string {
  if (model === 'jev-preview') return 'jev-1.16.0';
  if (model === 'jev-latest') return 'jev-1.14.0';
  return model;
}

/** Native success envelopes for cross-provider tests with one Noul question named q. */
export function noulReply({ id, defaultModel }: { id: string; defaultModel: string }): Response {
  if (id === 'google')
    return Response.json({
      answers: { q: { type: 'noul', noul: 0.8, confidence: 0.8 } },
      usage: { total_input_tokens: 1000, total_output_tokens: 0 },
    });
  return Response.json({
    model: defaultModel,
    answers:
      id === 'openai' ? [{ name: 'q', type: 'predicate', probability: 0.8 }] : { q: { type: 'noul', noul: 0.8 } },
    usage: { input_tokens: 1000, output_tokens: 0 },
  });
}
