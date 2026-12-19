---
title: Work with graphs
sidebar_label: Graphs
---

A graph defines a workflow inside a [project](./working-with-projects.md).
Use a separate graph for each task you want to run, test or call independently.
For example, an [AI agent](./ai-workflows.md#let-a-model-call-a-tool) can use
one graph for the conversation and another to look up an order.

## Creating a graph

Right-click empty space in the graph tree and choose **New Graph**.
Right-click the graph and choose **Graph info** to set a name and description.
Save the project with **Ctrl+S** or **Cmd+S**.

Select a graph to open it. Use the previous and next buttons on the canvas
toolbar to retrace your steps. With the graph tree focused, press **F2** to
rename the current graph, **Enter** to accept or **Esc** to cancel.

A broken-thread icon means Rivet couldn't trace a call from the Main Graph
or a web app through known graph references or tool handlers. You can still
open and run the graph. Check dynamic calls before deleting it.

## Searching a project

Press **Ctrl+F** or **Cmd+F** on the canvas. Search includes unopened graphs,
the Node library, graph and node names, partial node IDs, descriptions, types
and content such as code and JSON templates. Searching a referenced project or
graph name can take you to the Subgraph node that calls it.

Inside a text editor or fullscreen output the shortcut searches that view.
Use [recordings](./recordings.md) to investigate past runs.

## Graph inputs

Add a [Graph Input](../node-reference/graph-input.mdx) for each value the caller
supplies. Give it an ID such as `topic` and set a default to test the graph
on its own. Connect the output to a node that needs the value.

## Graph outputs

Add a [Graph Output](../node-reference/graph-output.mdx) with an ID such as
`summary` and connect the result to it. These IDs become ports when you
[call the graph as a subgraph](./subgraphs.md). An output shown under a node
is local to the run until you expose it through Graph Output.

## Running a graph

Choose **Run** to test the open graph. [Inspect node outputs](./live-debugging.md)
or [rerun part of the graph](./executing-ai-chains.md#run-from-here) as you edit.
In Studio Server, an [endpoint](./workflow-endpoints.md) runs the project's
**Main Graph**. A [web app](./rivet-web-apps.md) can call a different graph.

## Importing and exporting graphs

In the editor, open a graph and choose **Menu → Export graph** to share it.
In the destination project, choose **Menu → Import graph**, select the exported
file and save. Check any references to other graphs, datasets and plugins.

## Deleting a graph

Right-click the graph and choose **Delete**. Check [callers in other projects](./subgraphs.md#deleting-a-graph-used-by-another-project)
before saving the deletion. Keep a backup if you may need the original.
