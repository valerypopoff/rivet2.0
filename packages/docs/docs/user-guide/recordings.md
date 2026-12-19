---
title: Record and replay runs
sidebar_label: Recordings
---

When a workflow or agent gives an unexpected answer, open **Run recordings**
in Studio Server. Replay a saved run to inspect inputs, model calls and
outputs without sending the requests again. Review recordings before sharing
them. They can include private data, prompts and credentials passed as inputs.

## Saving a recording

Studio Server records endpoint calls and web app actions automatically when
server recording is enabled. In **Settings → Run recordings**, check **Days to
keep recordings** and **Runs kept per workflow endpoint**. Either limit can
remove older runs and shorten the history in [Run statistics](./run-statistics.md).

- **Editor runs** — enable **Rivet settings → Graphs → Record local graph executions**
  to include runs you start from the Studio Server editor with [Browser or Node](./executors.md).
  This setting doesn't upload external debugger sessions.
- **Scheduled runs** — enable **Record these runs** on the [schedule](./scheduled-runs.md).

Both depend on server recording. On desktop, choose **Save Recording** after a
captured run to save a `.rivet-recording` file on your computer.

## Loading a recording

### Finding recordings in Rivet Server

Open **Run recordings** in the project sidebar. Choose **Any** or select a
project. You can also right-click a project and choose **Inspect recordings**.

- Use **Bad only** to narrow the list to runs with problems.
- Use **Filter by input** with a JSON path such as `$.requestId` and the
  expected value. Choose **Apply**. The browser remembers recently applied paths.
- **Stop search** keeps the matches so far. A stopped search or a warning about
  unavailable recordings means the results may be incomplete.

Select a recording to open it in its own tab. Use the card menu for diagnostic
details or deletion. Deleting a recording also affects the available
[run statistics](#estimated-cost-statistics).

### Roots and sub-runs

Expand a root run to inspect calls to other projects, including nested
[Subgraphs](./subgraphs.md). Input search checks the root request. Expand a
match to see its linked calls. A child can fail while its caller succeeds
if the caller handles the error. **Show diagnostic details** includes a
correlation ID for matching related calls when available.

### Pending or unavailable recordings

Execution and replay availability are separate. A successful run can have
no playable recording.

| Status | What to do |
| --- | --- |
| **Accepted** | Wait for execution confirmation. |
| **Pending** | Refresh later while Rivet saves the replay. |
| **Recording unavailable** | Inspect the available run details. The replay data is missing. |
| **Outcome unknown** or **No final result** | Check external effects before retrying. Rivet lacks a confirmed outcome. |

### Loading a recording file

Choose **Load Recording** from the Run menu or press **Ctrl+Shift+O** or
**Cmd+Shift+O**. Select your recording file. To generate one in code, see the
[recording API](../api-reference/recording.md).

## Playing a recording

Choose **Play Recording**. Chat responses can stream during playback while
intermediate steps replay quickly. [Run Activity](./features/run-activity.md)
shows recorded timings when available. Use **Pause**, **Resume** or **Abort**
to control playback.

Choose **Export recording** in the Run menu to save the original evidence.
Use **Unload Recording** to return to a normal project or close a standalone
server recording tab.

## Estimated cost statistics

[Run statistics](./run-statistics.md) shows duration and estimated cost across
retained recordings. Select an endpoint to follow it across projects, or a
project to follow its own history.
