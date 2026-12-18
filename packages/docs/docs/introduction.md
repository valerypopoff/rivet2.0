---
slug: /user-guide
---

# Introduction to Rivet

Welcome to the Rivet User Guide. Rivet 2 is a desktop app for building, debugging, testing, and running AI workflows visually.

You create `.rivet-project` files by placing nodes on a canvas, connecting them with wires, configuring each node, and running the graph while Rivet shows you the data moving through it.

Rivet is built for creating AI workflows, but non-AI workflows work well too. You can build workflows without writing code at all, or use special code nodes when a particular operation is easier to express in JavaScript. That makes Rivet a low-code tool: visual by default, code-friendly when you want it.

Rivet can be used for quick experiments and for production-ready workflows that power high-load products and features. It can also run as a self-hosted web app through [Rivet Studio Server](https://github.com/valerypopoff/rivet2.0/tree/develop/deploy/studio-server).

This guide covers the Rivet editor, with Studio Server features called out
separately. Start with [Deploy Studio Server](/studio-server) for its browser
workspace, publishing, scheduled runs, and server settings. If you are integrating
Rivet into another application, start with the [Rivet API Reference](/api-reference).

## Search The Documentation

Use **Search** in the top navigation to find pages, headings, and relevant text across the User Guide, tutorials, API Reference, Node Reference, CLI, and site pages. Press **Ctrl+K** on Windows/Linux or **Cmd+K** on macOS to focus it, then use the arrow keys and **Enter** to open a result. Rivet highlights the searched words on the destination page. On a narrow screen, select the magnifying-glass button in the top bar to open the same search field.

## What You Can Do In The App

### Build Graphs Visually

Rivet's node-based editor helps you create AI workflows without hiding the flow of data. You can inspect every node, follow each wire, and see intermediate values while a graph is running.

Start with the [overview of the interface](/user-guide/overview-of-interface), then learn how to [add and connect nodes](/user-guide/adding-connecting-nodes).

### Use Built-In Nodes

Rivet includes built-in nodes for text, LLM chat, HTTP calls, JSON and YAML extraction, loops, matching, subgraphs, datasets, files, MCP tools, and code. These nodes can be combined into larger workflows and reused across projects.

Documentation for every built-in node is available in the [Node Reference](/node-reference).

### Run And Debug Workflows

You can run graphs directly from the desktop app in Browser or Node executor mode. Browser mode is convenient for simple workflows. Node mode is better for serious local workflows that need local files, MCP, package-backed code, or fewer browser limitations.

Rivet also gives you live run data, node outputs, run history, and debugging views so you can see what happened at each step.

### Share a Form or Chat Assistant

Build a [Rivet web app](./user-guide/rivet-web-apps.md) around a graph and
[publish it on Studio Server](./studio-server.mdx#publish-a-web-app). If the
same assistant appears on several pages, use
[`storageScope` in the iframe URL](./user-guide/rivet-web-apps.md#keeping-separate-chats-per-page)
to give each page its own conversation.

### Work With Projects

Rivet projects can contain multiple graphs, datasets, plugin usage, and app-specific workflow settings. The graph tree, project sidebar, and workspace tools help you organize larger projects without leaving the app.

See [working with projects](/user-guide/working-with-projects), [working with graphs](/user-guide/working-with-graphs), and [executing workflows](/user-guide/executing-ai-chains).

Use [project-wide search](/user-guide/working-with-graphs#searching-a-project) to
find node IDs, complete Code or Object text, and the project/graph names targeted
by Subgraph nodes. In Studio Server, [project relationships and bundle maps](/user-guide/working-with-projects#project-status-and-relationships-in-studio-server)
show dependencies, callers, and their publication status.

### Inspect Complete Runs

The desktop app includes Prompt Designer, Data Studio, the Evaluations workspace, and a
run-level [Run Activity](/user-guide/features/run-activity) drawer. Run Activity
keeps the graph canvas available while you follow activity across the root
graph, subgraphs, LLM calls, delegated tools, and errors.

### Extend Rivet With Plugins

Plugins add node types to the desktop app. You install plugins in Settings > Plugins, then add their nodes to any graph. Rivet tracks which plugin nodes a project actually uses when the project is saved.

See [Plugins](/user-guide/plugins) for more information.

## Get Started

1. [Install Rivet](/getting-started/installation)
2. [Set up providers and app settings](/getting-started/setup)
3. [Build your first AI workflow](/getting-started/first-ai-agent)
4. [Learn the interface](/user-guide/overview-of-interface)
5. [Browse the node library](/node-reference)
