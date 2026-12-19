---
title: Read evaluation results
sidebar_label: Results and baselines
---

In **Evaluations**, select a suite and open **Runs**. If you have no runs yet,
[create a suite](./evaluations-getting-started.md) or [use a benchmark](../evaluations.md)
to inspect outputs without a quality check.

## Inspect a trial

Expand a case and trial. Compare its inputs and actual outputs with the
expected values, then check the verdict or score. Inspect provider attempts,
latency, tool calls and the recording when available.

| Result | What it tells you |
| --- | --- |
| **Execution** | Whether the graph completed, errored or was canceled. |
| **Quality** | Whether required checks passed or what score the evaluators assigned. A benchmark reports **Not evaluated**. **Unable to evaluate** means there wasn't enough valid evidence for a verdict. |
| **Accounting** | Whether usage and cost figures are complete. Missing prices can make this partial even when the quality check passed. |

In **Scoring**, Rivet combines the evaluators' scores using their weights,
averages trials for each case, then gives each case equal weight in the overall
score. Check individual cases for regressions hidden by the average.

## Compare against a baseline

1. Promote a completed run you trust to a baseline. Scoring requires complete
   score coverage.
2. Make one change and run the suite again. Keep the dataset and settings
   consistent so you can interpret the difference.
3. Choose **Compare**. Check which cases changed as well as the overall
   score, time and cost.

A stale comparison means the graph, evaluator, dataset or settings have
changed. Inspect the difference before accepting a new baseline.

By default, failed trials and promoted baselines retain recordings. Successful
candidate recordings can expire. [Manage datasets and retention](./features/evaluations.md)
or [run the suite in CI](./evaluations-library.md).
