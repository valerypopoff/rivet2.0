---
title: Run evaluations outside the editor
sidebar_label: CLI and automation
---

Export your suite to run the same checks in CI or a Node application. The
CLI reads exported files. It doesn't connect to the Studio Server evaluation
library or open desktop app storage.

## CLI

1. In [Evaluations](./features/evaluations.md#import-export-and-deletion),
   choose **Export suite + dataset**.
2. Save the project containing the target and evaluator graphs. In Studio Server,
   right-click it and choose **Download project**. Provide the dependencies
   and [keys used by the nodes or profiles](../getting-started/setup.md) in
   the test environment.
3. Run the exported suite against that project.

```bash
npx @valerypopoff/rivet2-cli evaluations run \
  --project assistant.rivet-project \
  --suite-file support-evaluation.json
```

Use `--json` for the full result or `--junit` for a CI report. See
[CLI options and exit codes](../cli/evaluations.md) to distinguish a quality
failure from a configuration or execution error.

## Programmatic API

Use [`@valerypopoff/rivet2-evaluations`](https://github.com/valerypopoff/rivet2.0/tree/main/packages/evaluations)
for a custom runner. Supply the project, suite, dataset and a graph execution
function to `runEvaluationSuite()`. Use `runEvaluationCases()` for a subset.
Return portable outputs and valid metrics, pass cancellation through and
save results in your own run store.
