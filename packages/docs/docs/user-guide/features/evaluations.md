---
title: Manage evaluation suites and datasets
sidebar_label: Suites and datasets
---

Open **Evaluations** to work with **Evaluation suites** and **Datasets**.
Open the project that contains your graphs when selecting or running targets
and evaluators. For a worked example, see [First evaluation](../evaluations-getting-started.md).

## Suites and datasets

A suite references one dataset. Editing a dataset changes future runs for
every suite that uses it. Duplicate or export it before changing shared cases.

| Field role | Purpose |
| --- | --- |
| **Graph input** | Supply a compatible target graph input. |
| **Deterministic check reference** | Provide an expected value for a check or evaluator. |
| **Evaluator metadata** | Pass context to the evaluator only. |

Use JSON syntax for objects, arrays, numbers and `any` values. Only enabled
cases run. To reuse a real example, open Run Activity and choose **Add run
inputs to evaluation dataset** for a root invocation. Supply expected values
yourself and remove sensitive information before sharing.

## Defining a suite

Under **Dataset and target**, bind each required input. Under **Quality check**,
choose a check type.

- **Pass/fail** needs a required check, required evaluator or aggregate threshold.
  A deterministic check can compare a whole output or a nested JSON path with
  a literal JSON value or a field in each case. Thresholds can cover quality,
  latency, error rates and cost.
- **Scoring** uses [evaluator graphs](../evaluator-graphs.md) with weighted scores.
  Pass/fail checks and thresholds are inactive in this mode.

## Execution settings and run actions

Enabled cases × **Trials per enabled case** gives the number of target runs.
Evaluators can add more calls. **Parallel graph runs concurrency** limits
simultaneous work (1–32). Start low if a provider has rate limits.

Use **Additional settings** for timeout, recording retention or a seed.
**Run evaluation** applies your checks. **Run execution benchmark** measures
the target only. [Review results and baselines](../evaluations.md).

## Where Evaluations are stored

Where you open Rivet determines which evaluation library you see.

### Working with a shared Rivet Server

Everyone using the same Studio Server shares the library. A server on
localhost has its own library too. A project download omits suites and
evaluation datasets. [Export them separately](#import-export-and-deletion)
to move them to another server or the desktop app.

If someone changed the same resource, choose **Use server version** to discard
your pending change or **Keep mine as copy** to save a new suite or dataset.
A pending deletion has no copy to keep. For a temporary connection failure,
choose **Retry save**.

### Local libraries

The desktop app and a standalone editor running without Studio Server each
keep a local library in their own app or browser profile. Export what you
need before changing machines or clearing app data.

Upgrading from an older desktop installation copies and verifies the previous
library, including history and recordings. If import fails, close other Rivet
windows, check free space and retry. Preserve the app profile and the original
`evaluations.sqlite3`, `-wal` and `-shm` files together. Later edits live in
IndexedDB.

## Import, export, and deletion

- **Dataset JSON** preserves the field definitions and cases. **Import** creates
  a dataset. **Import (replace)** overwrites the selected one.
- **CSV** replaces case rows only. Start with an exported CSV, keep the same
  columns and encode field values as JSON.
- **Export suite + dataset** includes one suite and its dataset. Importing the
  bundle creates new resources. Graphs, baselines, recordings and history stay
  separate. Check graph bindings in the destination project.

Deleting a suite removes its definition and baselines. Deleting a dataset also
deletes suites that use it and their baselines. Historical runs remain scoped
to their projects. You can't delete resources in use by a live run.
