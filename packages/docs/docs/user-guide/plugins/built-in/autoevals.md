---
title: Autoevals plugin
sidebar_label: Autoevals
---

Use **Autoevals** to score one response inside a graph. Use
[Evaluations](../../../evaluations.md) to run a suite of examples and
compare versions of a workflow.

## Autoevals node

1. [Install Autoevals](../../plugins.md). Model-based checks use the executor's
   OpenAI key, such as [`OPENAI_API_KEY` on Studio Server](../../server-settings.md#environment-variables).
   The plugin doesn't inherit the profile of the node being tested.
2. Add **Autoevals** and choose the check you need, such as factuality.
3. Connect the answer to **Output**. Supply **Expected** and other inputs
   requested by the chosen check, then run the graph.
4. Inspect **Score**. Check the explanation before treating the score as
   a reliable measure of quality.

## Evaluations

The node's score is between 0 and 1. To use it in a
[scoring evaluator](../../evaluator-graphs.md), multiply by 100 and expose
the result as `result.score`. A node score of `0.87` becomes `87`.
