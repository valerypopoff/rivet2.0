---
title: Build AI workflows and agents
sidebar_label: Chat, agents and decisions
---

Use **LLM Chat** to generate a response or build an [agent that calls tools](#let-a-model-call-a-tool).
Use **Decision AI** to evaluate the same evidence against questions with
defined answer choices.

## Ask a model for a response

Connect a [Text](../node-reference/text.mdx) or Prompt node to **Prompt** on
[LLM Chat](../node-reference/llm-chat.mdx). Choose the provider, model and
[API key source](../getting-started/setup.md) on the node or its **LLM Profile**.
Connect **Response** to the next step. For a first example, follow
[Build your first workflow](../getting-started/first-ai-agent.md).

- For another model to rewrite the result, connect **Response** to a new
  Text template such as `Summarize this in one sentence: {{draft}}`, then
  pass it to another LLM Chat.
- To continue a conversation, use **All Messages** as the history and append
  the next user message before calling the model again.
- For a machine-readable answer, set a structured response format and check
  the type on **Response** before connecting it.

## Classify a request with Decision AI

Suppose you need to route a message to billing or support.

1. Add a [Decision AI Question](../node-reference/classifier-question.mdx).
   Give it the question ID `department`, select **Choice** and add criteria
   named `billing` and `support`. Describe when each applies.
2. Connect **Question** to **Questions 1** on [Decision AI run](../node-reference/classifier-evaluate.mdx).
   Connect a Text node containing `I was charged twice` to **State**.
3. Choose a provider, compatible model and [API key source](../getting-started/setup.md#set-up-one-node) in the run node.
4. Run the graph. Inspect the `department` entry in **Answers** before
   [routing the result](./control-flow.md).

Add another question with a different ID to evaluate the same message in the
same batch. Each question sees the same state. For a decision that depends on
a previous answer, use a second run node.

## Share provider settings

[Reuse a profile](../getting-started/setup.md#reuse-a-profile) to change the
model or key source for several nodes in one place. With **From profile**,
edit the connected profile to change those settings.

An ordered array of profiles lets Rivet try a fallback if a request fails.
See [LLM Profile](../node-reference/llm-profile.mdx) and
[Decision AI Profile](../node-reference/classifier-profile.mdx) for supported
settings. Before retrying a costly run, check **LLM Attempts** or
**Decision AI Attempts** to see which requests were made.

## Build an agent that calls a tool {#let-a-model-call-a-tool}

An order support agent can decide when to look up an order before answering.
Start with an [LLM Chat node](#ask-a-model-for-a-response) and a model that supports tools.

1. Create a handler graph. Connect a string **Graph Input** with ID `orderId`
   to a Text node containing `Order {{orderId}} has shipped.` Connect the Text
   output to a string **Graph Output** with ID `output`.
2. In the agent's graph, add a [Tool](../node-reference/gpt-function.mdx).
   Set **Name** to `lookup_order` and **Description** to `Look up the status of an order.`
   Paste this into **Schema**.

   ```json
   {
     "type": "object",
     "properties": { "orderId": { "type": "string" } },
     "required": ["orderId"]
   }
   ```

3. On **LLM Chat**, enable **Tool use** and **Auto-continue after toolcalls run**.
   Connect **Function** on Tool to **Tools** on LLM Chat.
4. Connect **Tool Calls** to **Tool Call** on one [Delegate Tool Call](../node-reference/delegate-tool-call.mdx).
   Turn off **Auto Delegate**, choose **Add Handler** and map `lookup_order`
   to the handler graph.
5. Connect a Text node containing `Look up the status of order A123.` to **Prompt** on LLM Chat.
   Run the graph. In [Run Activity](./features/run-activity.md), open **Models and tools**
   to see the tool call. The double-headed wire carries `Order A123 has shipped.`
   back to the model, which returns its answer on **Response**.

To serve the agent, replace the test message with a [Graph Input](./working-with-graphs.md#graph-inputs)
and connect **Response** to a Graph Output. When you replace the sample status
with a real lookup, check the caller's access to each order in the handler.
Test on [localhost](../studio-server.mdx#start-a-local-server), then
[publish a chat app](./rivet-web-apps.md#building-a-chat-app) or
[expose the agent as an endpoint](./workflow-endpoints.md).

### Multiple tool calls

Calls in one response can run concurrently. The Delegate's **Message** output
can carry a progress message for each call. Use [Start Async Branch](../node-reference/start-async-branch.mdx)
for independent work. Wait for the final **Response** before displaying a final answer.

If the model requests an unknown tool or hits the tool-round limit, inspect
the unresolved calls. Multiple eligible Delegates cause a wiring error.
[Many-item mode](./splitting.md) handles continuation per item and doesn't
use a shared two-way Delegate connection.
