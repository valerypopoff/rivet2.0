---
slug: /user-guide
title: Rivet User Guide
sidebar_label: Start here
description: Build, debug and publish AI workflows and agents in Rivet Studio Server.
---

Rivet lets you build **AI workflows and agents** visually. Use Rivet Studio Server
in your browser to test them locally or run them in production. You can also
automate tasks that don't need an AI model.

A **project** holds one or more
**graphs**. Each **node** in a graph does one job. Wires carry the result of one
node to the next. You can build a workflow without code or add JavaScript where
you need it.

## Build your first workflow

1. [Open Rivet in your browser](./getting-started/installation.md) or try the desktop app.
2. [Connect a model provider](./getting-started/setup.md) for AI tasks.
3. [Build a two-node graph](./getting-started/first-ai-agent.md) and inspect the answer.

For a first run without a model or an API key, follow the **Text** step in
[the walkthrough](./getting-started/first-ai-agent.md#run-a-text-node).

## Find a task

| I want to… | Start here |
| --- | --- |
| Find my way around | [Editor](./user-guide/overview-of-interface.md) · [Projects](./user-guide/working-with-projects.md) · [Graphs](./user-guide/working-with-graphs.md) |
| Transform data | [Connect nodes](./user-guide/adding-connecting-nodes.md) · [Use variables](./user-guide/variables.md) · [Process a list](./user-guide/splitting.md) |
| Reuse logic | [Subgraphs](./user-guide/subgraphs.md) · [Node library](./user-guide/adding-connecting-nodes.md#reusing-nodes-with-the-node-library) |
| Use AI | [Chat and decisions](./user-guide/ai-workflows.md) · [Build an agent](./user-guide/ai-workflows.md#let-a-model-call-a-tool) · [Knowledge sources](./user-guide/knowledge-sources.md) |
| Find a problem | [Inspect a run](./user-guide/live-debugging.md) · [Run Activity](./user-guide/features/run-activity.md) · [Replay a recording](./user-guide/recordings.md) |
| Check whether a change helped | [Compare prompts](./user-guide/features/prompt-designer.md) · [Evaluations](./evaluations.md) |
| Share a workflow | [Build a form or chat](./user-guide/rivet-web-apps.md) · [Publish an endpoint](./user-guide/workflow-endpoints.md) · [Schedule a run](./user-guide/scheduled-runs.md) |
| Monitor production | [Run statistics](./user-guide/run-statistics.md) · [Workflow events](./user-guide/workflow-events.md) |
| Host Rivet | [Deploy Studio Server](./studio-server.mdx) · [Manage access](./user-guide/server-settings.md) |

## Look up a specific node or API

Use the [Node Reference](/node-reference) for ports and settings, the
[Tutorial](/tutorial) for a longer example, or the [API Reference](/api-reference)
to run graphs from your application. Press **Ctrl+K** or **Cmd+K** to search the docs.
