---
title: Run your first evaluation
sidebar_label: First evaluation
---

Test a greeting graph with two names. An exact match lets you verify the
whole setup without an AI provider.

## Create the dataset and target

1. In **Canvas**, make a graph named `Greeting`. Add a string **Graph Input**
   with ID `name`. Connect it to the **name** port of a Text node containing
   `Hello {{name}}!`. Connect the result to a string **Graph Output** with ID
   `greeting`. Save the project.
2. Open **Evaluations** and choose **+** beside **Evaluation suites**.
   Name the suite, choose `Greeting` as its target and create a dataset.
3. In **Datasets**, select the dataset. Add two string fields. Give `name` the
   role **Graph input** and `expected` the role **Deterministic check reference**.
4. Add the cases below and leave both enabled.

| Case | name | expected |
| --- | --- | --- |
| First greeting | Ada | Hello Ada! |
| Second greeting | Lin | Hello Lin! |

## Choose how results are judged

1. Return to the suite. Under **Dataset and target**, bind the graph input
   `name` to the dataset field `name`.
2. Under **Quality check**, choose **Pass/fail** and add a required
   deterministic check. Select `greeting` as the target output, compare for
   equality and use the dataset field `expected` as the reference.

A reference field only stores a value. You must add the check that uses it.

## Configure and run

Set **Trials per enabled case** to `1` and choose **Run evaluation**. Both
cases should pass. If Rivet cannot start, check field types, the selected
graph and dataset, and any unbound inputs. Only inputs with static defaults
can be left unbound.

## Runs and baselines

Open **Runs** and inspect a trial. To see what a failure looks like, change the
Text node to `Hi {{name}}!`, save and run again. Execution can succeed while
the two quality checks fail. Restore the original text before continuing.

Next, [compare results](./evaluations.md) or [add an evaluator graph](./evaluator-graphs.md)
for answers that can't be judged by equality.
