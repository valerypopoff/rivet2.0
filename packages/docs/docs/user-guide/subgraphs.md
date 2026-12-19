---
title: Subgraphs
---

Use a [Subgraph](../node-reference/subgraph.mdx) node to call one graph from
another. For example, put address validation in one graph and reuse it in
checkout and account creation.

## Creating a subgraph

1. Create a graph named `Validate address`. Add a **Graph Input** with ID
   `address` and a test default.
2. Connect your validation steps. Return the result through a **Graph Output**
   named `valid`. Run the graph by itself to check the result.
3. Save the project. In the caller, add **Subgraph**, select the validation
   graph, then connect **address** and **valid**.

### Create Subgraph helper

To extract existing steps, select several nodes, right-click and choose
**Create Subgraph**. The original nodes stay in place. Give the new graph a
name, add inputs and outputs, and test it before replacing the original steps.
Avoid running both copies if they can cause external changes.

## Calling a subgraph

In Studio Server, **Graph source** determines where to look.

| Source | Choose it for |
| --- | --- |
| **This project** | Another graph in the caller's project. |
| **Same bundle** | Another member of the same [bundle](./project-bundles.md). |
| **Other projects** | An ordinary project outside the bundle. |

For a different project, choose **Saved latest** for its saved draft or
**Published** for its published version. In editor runs these are resolved
for each new run. A [captured endpoint](./workflow-endpoints.md) retains the
dependency revisions it published. [Web apps](./rivet-web-apps.md#test-update-or-unpublish)
continue to follow live version choices.

The child shares the run's globals and stored values. Pass required data
through Graph Inputs instead of relying on another project's global defaults.
When recording is enabled, called projects can have [linked recordings](./recordings.md#roots-and-sub-runs).

### Rearranging Subgraph ports

Right-click the node, choose **Rearrange inputs/outputs** and drag the labels.
The layout changes only this node. Renaming a Graph Input or Output on the
same underlying node normally preserves wires. After changing versions, types
or port identities, review any warning and reselect the target before running.

### Skip unused outputs

By default the entire child runs, even steps whose results you don't use.
**Outputs → Skip unused outputs** runs only work needed for connected outputs.
Shared dependencies still run. With no needed outputs the child can be skipped
entirely. Leave this off if the child needs to write data, emit events or
perform other work on an unconnected path.

### Streaming a named output to a parent graph

- **One early result.** In the child, put [Stream value](../node-reference/stream-value.mdx)
  directly before Graph Output. In the parent, connect the named Subgraph port
  to [Catch streaming chunks](../node-reference/catch-streaming-chunks.mdx)
  with **Number of chunks** set to `1`. The child can still fail later.
- **A stream of text.** Enable **Stream response** on LLM Chat. Connect
  **Response** directly to a named Graph Output. In the parent, use
  [Watch streaming](../node-reference/watch-streaming-output.mdx) on the matching
  port. Watch also sees the final value. Use [Stop](../node-reference/stop-watching-streaming-output.mdx)
  to end processing when you have enough.

An intermediate transformation, a conditional or many-item output, or **Use Error Output**
on the Subgraph can delay delivery until completion.

## Deleting a graph used by another project

Review the server's dependency check before confirming. **Saved latest** calls
can break when you save the deletion. Live **Published** calls can break on the
next publication. Captured endpoint revisions retain their dependencies. If the
check is incomplete, inspect the [project relationships](./working-with-projects.md#project-status-and-relationships-in-studio-server)
and update callers first.
