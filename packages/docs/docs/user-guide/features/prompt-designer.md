---
title: Prompt Designer
---

Use Prompt Designer to try a prompt without rerunning the entire graph.

1. Run a graph with an inline [LLM Chat](../../node-reference/llm-chat.mdx)
   node so you have example inputs. Click the node's flask icon.
2. Inspect the messages and the previous response. Edit one instruction or
   change a generation setting, such as temperature.
3. Choose **Run** to send a new request. Compare the response with the original.
   Each preview makes a model call.

## Test a change on more examples

Choose **Open in Evaluations** to try the candidate settings with a
[dataset](../evaluations-getting-started.md). Check the target graph and
bindings before running. Opening Evaluations doesn't save the candidate to
your project. Make the changes you want to keep in the graph and save it.
