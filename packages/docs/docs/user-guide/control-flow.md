---
title: Control flow
---

Use branches to decide which steps run. A wire can carry a value or tell the
next node to skip a path. The canvas shows a skipped result as **Not Ran**.

## Route a value

For example, send a message for review only when a check fails.

1. Connect a boolean such as `approved` to **If** on an [If node](../node-reference/if.mdx).
2. Connect the message to **Value**.
3. Send the **True** output to the approved path and **False** to the review path.
4. If both paths produce a result for the same next step, connect their results
   to [Coalesce](../node-reference/coalesce-new.mdx). It picks the first usable
   input in port order.

Use [Match case](../node-reference/match-case.mdx) when there are several
possible labels, such as billing, support and sales.

## Control flow exclusions

The inactive output carries `control-flow-excluded`. Most downstream nodes skip
when they receive it. Disabling a node leaves its wires in place, so its consumers
can also show **Not Ran**. Disconnect an input if you want the receiving node
to use its own unconnected behavior.

| Question | What to use |
| --- | --- |
| Did every connected input run, even if its value was `false`, `0` or empty? | [Did Run](../node-reference/did-run.mdx) |
| Which branch produced a value? | **Coalesce** skips excluded inputs. Enable its ignore options to skip `null` or `undefined` too. |
| Which of two values should I use? | [If/Else](../node-reference/if-else.mdx) selects a value based on a condition. |

If a node was skipped unexpectedly, trace its wires back to the first **Not Ran**
output. Check the condition, disabled nodes and required ports. For repeated
work, see [Loops](./loops.md).
