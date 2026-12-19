---
title: Choose an executor
sidebar_label: Executors
---

In Studio Server, you edit in the browser and choose where the graph runs.
Open the menu beside **Run**. Select **Node** to run on the server or
**Browser** to run in the open tab. Set the startup default under
**Rivet settings → General → Default executor**.

The selection applies to editor runs. Studio Server runs published
[endpoints](./workflow-endpoints.md), [web app actions](./rivet-web-apps.md#publishing-on-rivet-studio-server)
and [schedules](./scheduled-runs.md) on the server even if you tested with **Browser**.

## Node

Use **Node** to test a workflow that needs server credentials, files, MCP or
packages in Code nodes. On a local Studio Server, file paths refer to the
server's environment, which can be a Docker container. On desktop, Node runs
directly on your computer. Check which files, libraries and credentials the
executor can access before running someone else's project.

If a model call fails after moving a graph, check the [API key source](../getting-started/setup.md)
in the node or its profile. For a named variable, verify that the
[server provides it](./server-settings.md#environment-variables).

## Browser

Choose **Browser** for transformations and other work that can run inside the
editor. Requests are subject to browser cross-origin rules (CORS). Code
can't use Node's `require` or `process` here. Server variables can be
unavailable to this executor.

## Remote

Choose **Remote Debugger** to [inspect a run started by another process](./remote-debugging.md).
While connected, the remote process controls execution. Choose **Stop Remote Debugger**
to return to the editor's run controls.
