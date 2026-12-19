---
title: Debug a live run
sidebar_label: Live debugging
---

Start with the first node whose output differs from what you expected.
Check its input wires before changing anything downstream.

## Follow a run

1. Click **Run**. Active nodes are highlighted. A spinner in the graph tree
   shows which graphs are running, including subgraphs.
2. Select a running graph. Zoom in on a node to see its output. Streaming nodes
   can show a partial answer while they run.
3. Copy or expand the output to inspect the full value. To display elapsed time
   when available, enable **Rivet settings → Graphs → Show node run durations**.

### Execution picker

For a loop or repeated call, use the number above the output to select an
invocation. To find the exact call across several graphs, open [Run Activity](./features/run-activity.md)
and select **Locate on canvas** on its row.

## Pausing and aborting

**Pause** lets current nodes finish and holds back new ones. Choose **Resume**
to continue. **Abort** stops the run. Calls that have already reached an
external service can still take effect.

## Try a fix

- If a node was skipped, [trace the branch](./control-flow.md).
- If a value has the wrong shape, check its [data type](./data-types.md).
- To retry only the affected steps, use [Run from here](./executing-ai-chains.md#run-from-here).
- To inspect a past run without repeating it, [load a recording](./recordings.md).
