---
title: Remote debugging
---

Use **Remote Debugger** to watch a request reach a saved Studio Server draft,
including on localhost. To investigate a published endpoint, open its
[recording](./recordings.md#finding-recordings-in-rivet-server). For a run
started with the editor's **Run** button, use [live debugging](./live-debugging.md).

## Connecting the Remote Debugger

1. Open the project that matches the version running remotely.
2. Choose **Remote Debugger** from the Run menu or press **F5**.
3. Enter the debugger's WebSocket URL and connect **before** starting the remote run.
4. Trigger the workflow in the other application. Watch the canvas or [Run Activity](./features/run-activity.md).

While connected, start runs from the remote process. **Stop Remote Debugger**
disconnects the editor. It does not cancel accepted work or prevent charges.

## Studio Server channels and run selection

For a saved draft, use the same channel code in the test client's endpoint
and the editor's debugger URL. For example, use `review7` with the default routes.

```text
POST /workflows-latest/orders@review7
wss://your-server/ws/latest-debugger@review7
```

Use the actual host and your server's configured latest route. The channel
code is case-sensitive and accepts 1–32 ASCII letters, digits, underscores
or hyphens. Keep the usual authentication. Anyone with authorized access to
the same channel can share observation and controls.

Omit the suffix on both URLs to use the default channel. It also receives
latest web-app actions. Published workflow endpoints don't appear here.

### Choosing a run

Open **?** for **Remote Debugger details**. Check the selected run's start
time, short ID and status before acting. A new matching run becomes selected
automatically, even while you inspect an earlier run. Use the source tab's
**Pause** or **Abort** controls for the selected run if supported.

### History, reconnects and stopping

A new connection waits for new runs. Choose **History** entries to inspect
up to eight retained runs in the current session. Selecting a run doesn't
execute it again. After a reconnect, a warning can indicate missing events.
Use a [recording](./recordings.md) for a more complete history if available.

If remote definitions differ from unsaved local work, check which revision
ran. A display placeholder can mean a value couldn't be represented in the
debugger. The original value remains in the running graph.

## Following calls across project tabs

Open the [bundle](./project-bundles.md) members before connecting from any
one of them. Each called member can display its own activity. A busy tab
keeps its existing run or recording. External dependencies and unrelated
projects stay separate. Stopping observation from any member disconnects
the bundle.

## Supporting remote debugging

For your own Node application, [start a debugger server](../api-reference/remote-debugging.md)
and attach it to the graph runner. Its default port is `21888`. Connect to
`ws://127.0.0.1:21888` when both processes run on your computer with that port.
