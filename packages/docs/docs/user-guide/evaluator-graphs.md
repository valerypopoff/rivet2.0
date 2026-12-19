---
title: Evaluator graphs
---

An evaluator is a graph that judges a result the target graph already produced.
Use one for domain-specific checks, retrieval quality or model-based scoring.
If the evaluator calls a model, [choose its key source](../getting-started/setup.md)
on that node or profile. Each trial can incur costs for both graphs.

## Bind the inputs

Create a graph with Graph Inputs such as `answer` and `reference`. Add it
under **Custom evaluator graphs** in the suite. Map `answer` to the target's
Graph Output and `reference` to a dataset field. Types must match and every
enabled case must supply the selected field.

For more context, bind the `case`, `inputs`, `expected`, `outputs` or `run` object
to a compatible input. By default evaluators skip target errors. Enable
**Run after target error** only if your evaluator can judge the failure.

## Return a result

Declare exactly one Graph Output named `result`, typed as `object` or `any`.
For example, a check that looks for required fields might return this object.

```json
{
  "passed": true,
  "score": 93,
  "message": "All required fields are present.",
  "evidence": { "missing": [] },
  "metrics": { "groundedness": 0.93 }
}
```

- **Pass/fail** requires a boolean `passed`. Enable **Required** for verdicts
  that must affect the overall result. Use a threshold such as
  `custom:groundedness` for a numeric metric.
- **Scoring** requires a numeric `score` from 0 to 100. A `passed` value
  doesn't affect this score. Multiply a normalized 0–1
  [AutoEval](./plugins/built-in/autoevals.md) score by 100 first.

The optional `message` explains the verdict. Use JSON for `evidence` and finite
numbers for metrics. [Inspect the result](./evaluations.md) on a small case
before running a large suite.
