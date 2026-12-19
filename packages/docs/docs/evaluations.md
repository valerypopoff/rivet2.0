---
title: Evaluations
sidebar_label: Choose a test
---

An evaluation tests a graph against a collection of examples. Use it to
check whether a change to a prompt, model or graph improves the results.

A **dataset** contains test cases. A **suite** maps them to a target graph
and describes how to judge its outputs. A **trial** runs one case once.
A **baseline** is a result you keep for comparison.

## Choose a test

| Goal | Choose |
| --- | --- |
| Require an exact answer or meet an acceptance threshold | **Pass/fail** with deterministic checks, evaluator verdicts or thresholds |
| Compare the quality of several acceptable answers | **Scoring** with an [evaluator graph](./user-guide/evaluator-graphs.md) that assigns 0–100 |
| Measure outputs, time and cost without judging quality | **Run execution benchmark** |

Start with a [small evaluation that needs no API key](./user-guide/evaluations-getting-started.md).
Then [compare runs](./user-guide/evaluations.md) or
[export a suite for automation](./user-guide/evaluations-library.md).

Evaluation datasets are separate from the tables graphs read in
[Data Studio](./user-guide/features/data-studio.md). See
[where evaluations are stored](./user-guide/features/evaluations.md#where-evaluations-are-stored)
before moving to another machine.
