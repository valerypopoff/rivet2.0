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
