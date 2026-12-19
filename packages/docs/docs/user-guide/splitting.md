---
title: Running Many Items
---

Use the run mode near the top of a node's settings to process a list.

| Mode | When to choose it |
| --- | --- |
| **Run once** | Pass the entire list to a node that accepts arrays. |
| **Many parallel runs** | Items are independent, such as summarizing separate files. |
| **Many sequential runs** | Process one item at a time, such as ordered writes. |

## How inputs are matched

For ordinary item inputs, Rivet pairs arrays by index and reuses a single value
for every item. Outputs are collected in input order. If one array is shorter,
later runs can receive a missing input. Check that related lists have matching
lengths. Some ports keep the entire array for each run.

## Example

1. In **Text**, enter `Translate {{phrase}} into {{language}}`.
2. Connect an array containing `Hello` and `Goodbye` to **phrase**, and one string, `French`, to **language**.
3. Set Text to **Many sequential runs**. Its output contains two prompts.
4. Connect the prompts to **LLM Chat** and choose a many-item mode there too.
   The **Response** output now contains one answer per prompt.

## Limits and concurrency

**Max runs** limits how many items get processed. In parallel mode,
**Max concurrent runs** limits simultaneous work. Reduce it if your provider
limits request rates. Each model call can cost money.

## Joining results

Use [Join](../node-reference/join.mdx) to combine strings with a separator.
Leave it on **Run once** so it receives the whole array.

## Nested many-item runs

For a list of lists, put the inner processing in a [subgraph](./subgraphs.md)
and run that subgraph once per outer item. Limit concurrency at both levels.
When the next step needs the previous result, use a [loop](./loops.md).
