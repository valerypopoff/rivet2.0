---
title: Run Activity
---

Open **Run activity** in the lower-right status bar to follow a run across
graphs, repeated nodes, model requests and tools. The drawer follows the
current or most recent run. For older work, use [recordings](../recordings.md).

## Read the timeline

Each row represents one node invocation. Expand it to inspect its graph, status,
timing and available request or error details. **Follow live** keeps the latest
events in view.

A graph can return an output while work continues in an asynchronous branch.
Check the run status before concluding that all work finished.

## Filter activity

- Select **Errors** to find a failure and inspect the first relevant error.
- Choose **Models and tools** to see model calls, Decision AI requests and
  tool handlers. Use **Inspect response** to check retries, fallback choices,
  HTTP status, token usage and estimated cost when available.
- Narrow the list by graph or search for a node or profile. Choose **All**
  to restore the full timeline.

## Return to the exact invocation

Choose **Locate on canvas** on a row to jump to the graph, node and invocation,
even when a loop called it several times. Use **Open full output** to inspect
the value. **Copy diagnostics** provides run identifiers for a bug report.

Activity is temporary. A row can outlive the detailed data it points to.
Old recordings and remote runs may contain less information. During replay,
timings reflect the recorded work.
