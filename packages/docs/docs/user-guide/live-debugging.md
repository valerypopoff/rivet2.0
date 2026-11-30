---
title: 'Live Debugging'
---

## Currently Executing Nodes

During the execution of a graph, the nodes that are currently executing will be highlighted in orange. For nodes that implement it, you can zoom in and examine the partial output (such as streaming data from an LLM) by hovering over the node.

## Currently Executing Graphs

When a graph is executing, such as when using subgraphs, a spinner will be shown beside the graph in the Graphs list. You can click on the graph to view it and its current data, such as the currently executing node.

## Node Output Data

For each node, after its execution, the output of the node will be shown below the node. You can see exactly what data was output from the node.

### Execution Picker

When a node runs multiple times, such as during a loop or repeated Subgraph
calls, use the numeric picker above its output to inspect each invocation.

For a larger run, open [Run Activity](./features/run-activity.md) and use a row's
**Locate on canvas** action. It selects the exact graph run and node invocation
represented by that row. A managed Studio Server [Remote Debugger](./remote-debugging.md)
also lets you choose among its retained runs. Use [recordings](./recordings.md)
for durable history after live execution data is no longer available.

## Pausing and Aborting

You may pause the current execution of the graph by clicking **Pause** in the top right. Any currently executing node will finish, but no new nodes will start executing. This is useful for examining the current state of the graph, without entirely aborting it.

To abort the current execution, click **Abort** in the top right.
