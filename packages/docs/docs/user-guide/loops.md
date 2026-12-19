---
title: Loops
sidebar_label: Loops
---

Use [Loop Until](../node-reference/loop-until.mdx) when the next step depends
on the previous result. For independent items in a list, use
[Running Many Items](./splitting.md).

## Repeat a graph until a condition is met

Suppose you want to check a job's status until it finishes.

1. Create a graph with a Graph Input named `jobId`. Use it to look up the status.
2. Add Graph Outputs named `jobId` and `status`. Pass the job ID through unchanged
   and return the status text. Include a delay if the service needs time between requests.
3. In the caller, add **Loop Until** and select that graph as **Target Graph**.
   Supply the initial job ID.
4. Set **Stop Condition** to **Input Equals Value**, **Input to Check** to
   `status` and **Target Value** to `done`. Despite the field name, Rivet
   checks the target graph's returned value.
5. Set **Max Iterations** to a small positive limit. Run and inspect **Iterations**
   and the final `status`.

Each pass uses the previous outputs as the next inputs. Give values you need
to carry forward matching input and output IDs. **All Outputs Set** stops when
no output is excluded. **Completed** can also be true after reaching the limit,
so check the final status before assuming the job succeeded.

## Loop Controller

Existing graphs may use **Loop Controller (legacy)** to carry values around
a cycle on one canvas. For each value, wire its starting value to **Input 1 Default**,
use **Output 1** in the loop body and feed the updated value back to **Input 1**.
Use another numbered pair for each additional value.

A truthy **Continue** starts another iteration. A false or excluded condition
stops the loop. An unconnected condition continues by default, so set an
iteration limit. Connect **Break** to the next step to receive an array of
the final input values.
