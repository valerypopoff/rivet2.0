---
title: Executing Workflows
sidebar_label: Run a graph
---

Open a graph and click **Run** to test your edits. For a workflow that needs
server resources, choose [Node](./executors.md#node) in the Run menu.
Inspect results under each node or open [Run Activity](./features/run-activity.md)
for a timeline of the whole graph.

**Run** uses the graph open in the editor. To let other applications call
your workflow or agent, save the project and [publish an endpoint](./workflow-endpoints.md).
For a browser interface, [publish a web app](./rivet-web-apps.md).

## Data flow

Wires determine when nodes can run. Moving a node to the right doesn't make
it run later. Two independent HTTP requests can start together. A Text node
that uses both results waits for both wires.

To enforce an order, connect the steps. This matters for operations such as
writing a [global value](./variables.md) before reading it. See
[control flow](./control-flow.md) for branches that deliberately skip work.

## Run from here

After a run, right-click a node and choose **Run from here** to rerun it and
its downstream nodes. Rivet reuses the previous inputs at the boundary.
Upstream and unrelated outputs can still show the earlier run.

If the action is unavailable, run the graph once to supply the missing inputs.
Inside an asynchronous branch, start at its **Start Async Branch** node.

## Freeze node output while editing

When you want to test downstream changes without repeating an expensive model
call, freeze its result.

1. Run the graph and wait for a successful output.
2. Right-click the node and choose **Freeze node output**. A snowflake marks
   the frozen result. You can also select several eligible nodes at once.
3. Edit the downstream steps and run again. Choose **Unfreeze node output**
   before testing with fresh data.

A frozen node still needs its normal inputs and an active branch. For repeated
invocations Rivet replays captured results in order, then reuses the last one.
Changing inputs can therefore give you an outdated result.

Freezing lasts only while the project is open. It's available in Browser and
built-in Node runs for eligible nodes. A frozen **Set Global** restores its
write. Don't rely on replay to repeat external effects. Check the menu for
restrictions on individual nodes.

## Next steps

- [Inspect a failure or pause a run](./live-debugging.md).
- [Chain responses or let a model call a tool](./ai-workflows.md).
- [Run the same node for a list of inputs](./splitting.md).
