---
title: Find your way around the editor
sidebar_label: Editor overview
---

In Studio Server, use the server sidebar to [open or create a project](./working-with-projects.md#creating-a-project).
Select **Canvas** in the editor to build and run a graph. The editor has its
own sidebar for the open project.

The server sidebar also gives you [Run recordings](./recordings.md),
[Run statistics](./run-statistics.md) and [Scheduled runs](./scheduled-runs.md).
On desktop, you work directly in the editor with project files.

## Project sidebar

| Control | Use it to |
| --- | --- |
| **Project settings** | Name the project, choose its Main Graph and inspect dependencies. |
| Graph tree | Open a graph, filter by name, or right-click for **Graph info**, duplicate and delete actions. |
| **Node library** | [Configure a node once](./adding-connecting-nodes.md#reusing-nodes-with-the-node-library) and link it into several graphs. |
| **Web Apps** | [Build a form or chat](./rivet-web-apps.md) that calls your graphs. |

Switch between open project tabs with **Shift+Page Up** (right) and
**Shift+Page Down** (left). In Studio Server, focus the editor first.

## Canvas

Drag the background to pan and scroll to zoom. Right-click empty space or press
**Space** to add a node. Press **Ctrl+F** or **Cmd+F** on the canvas to
[search the project](./working-with-graphs.md#searching-a-project).

### Node editor

Click a node's gear to edit it. Change its title to describe its job.
Use **Variants** to save and switch between configurations, such as two
versions of a prompt. Choose a [run mode](./splitting.md) to process one
value or many. Press **Esc** or click the canvas to close the editor.

### Generate using AI

The sparkles button on the canvas opens Graph Builder. Describe your change,
choose a **Model** and, when supported, a **Reasoning** level. Choose which
graphs Rivet may edit and whether it can create helpers, then click **Generate**
or press **Cmd+Enter** on macOS or **Ctrl+Enter** elsewhere.

The model can read the entire current graph, even when you select only
a few nodes to edit. Use **Read-only context** to share other workflows
without granting permission to edit them.

Review the draft and warnings. Use **Request changes** to refine it.
If the model cannot complete a follow-up, you can still apply the last
successful preview while your project remains unchanged.
Choose **Apply** to publish the draft or **Discard** to drop it.
Rivet checks the graph structure without running it. Run the graph after
applying to verify the results. You can undo an applied change. Closing the
dialog restores your default model.

In a text or code editor, **Generate using AI** drafts content for that field.
Set the default drafting model in **Rivet settings → LLM**. Review any
sensitive graph or field content before sending it to that provider. For a
model call inside a workflow, [choose the model and key source in the node or profile](../getting-started/setup.md).

## Workspaces

- **Canvas** is where you edit and [run graphs](./executing-ai-chains.md).
- **Data Studio** manages [project datasets](./features/data-studio.md).
- **Evaluations** [tests graphs against examples](../evaluations.md).
- **Prompt Designer** opens from the flask on a chat node to [compare prompts](./features/prompt-designer.md).

To follow a run without leaving the canvas, open [Run Activity](./features/run-activity.md).

## Action bar

Use **Run**, **Pause**, **Resume** and **Abort** to control the current run.
The menu beside Run lets you [choose an executor](./executors.md) or
[connect a debugger](./remote-debugging.md). Open **Menu → Rivet settings**
to change editor preferences such as the theme and default executor.
